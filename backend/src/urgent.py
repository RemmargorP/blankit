"""Urgent help: a nearby shelter gives some of its own blankets to a delivery already on the road.

The promises live on the trip as `helps`, so the trip's version guards them. Each one is
`to_collect`, then `collected` once it is on the vehicle and `delivered` after the next
drop-off, or `cancelled` if it is no longer needed or nothing was handed over.
"""

from datetime import datetime, timedelta, timezone
from uuid import uuid4

if __package__:
    from . import board, detours, dispatch, trips
else:
    import board
    import detours
    import dispatch
    import trips


NEARBY_MINUTES = 10
RESTOCK_HOURS = 3


def waiting(trip):
    return [item for item in trip.get("helps", []) if item["status"] == "to_collect"]


def gap(trip, request):
    """What the urgent shelter still needs beyond what is on board or already promised."""
    coming = trip["onBoardQuantity"] - trip.get("detourReservedQuantity", 0)
    return max(0, request["shortage"] - coming - sum(item["quantity"] for item in waiting(trip)))


def room(table, trip):
    volunteer = trips.get_item(table, trips.volunteer_key(trip["volunteerId"]))
    return volunteer["capacity"] - sum(item["quantity"] for item in waiting(trip))


def shelter_record(table, shelter_id):
    return trips.get_item(table, {"pk": f"SHELTER#{shelter_id}", "sk": "METADATA"})


def minutes_between(table, trip, first, second):
    hub = trips.get_item(table, trips.hub_key(trip["hubId"]))
    return hub.get("travelMinutesPerGridUnit", 2) * sum(
        abs(first["location"][axis] - second["location"][axis]) for axis in ("x", "y")
    )


def opportunity(table, trip, shelter_id):
    """What this shelter could give to the trip, or None."""
    if trip["status"] != "out_for_delivery" or trip.get("activeOfferId") or trip["shelterId"] == shelter_id:
        return None
    request = detours.primary_request(table, trip)
    if not request.get("urgent") or request["status"] == "cancelled":
        return None
    amount = min(gap(trip, request), room(table, trip))
    helper, receiver = shelter_record(table, shelter_id), shelter_record(table, trip["shelterId"])
    if amount <= 0 or not helper or not receiver:
        return None
    if board.is_test_record(helper, shelter_id) != board.is_test_record(receiver, trip["shelterId"]):
        return None
    minutes = minutes_between(table, trip, helper, receiver)
    if minutes > NEARBY_MINUTES or not dispatch.within_window(request, minutes, trips.now_epoch()):
        return None
    return {"tripId": trip["tripId"], "shelterId": trip["shelterId"], "quantity": amount,
            "minutes": minutes}, request


def list_calls(table, shelter_id):
    result = []
    for item in board.scan_items(table):
        found = opportunity(table, item["trip"], shelter_id) if item.get("trip") else None
        if found:
            result.append(found[0])
    return sorted(result, key=lambda call: (call["minutes"], call["tripId"]))


def promise(table, trip_id, shelter_id, help_id, quantity):
    """The nearby shelter decides how many to give. The same driver collects them."""
    item = trips.get_item(table, trips.trip_key(trip_id))
    if not item:
        return 404, {"message": "Trip not found"}
    trip = item["trip"]
    previous = next((entry for entry in trip.get("helps", []) if entry["helpId"] == help_id), None)
    if previous:
        if (previous["shelterId"], previous["promisedQuantity"]) != (shelter_id, quantity):
            raise trips.TripConflict("helpId is already in use for this trip")
        return 200, trip
    found = opportunity(table, trip, shelter_id)
    if not found:
        raise trips.TripConflict("This shelter no longer needs extra blankets")
    call, request = found
    if quantity > call["quantity"]:
        raise trips.TripConflict(f"They can only use {int(call['quantity'])} more")
    entry = {"helpId": help_id, "shelterId": shelter_id, "quantity": quantity,
             "promisedQuantity": quantity, "status": "to_collect"}
    update = trips.versioned_update(table, trips.trip_key(trip_id), "trip", trip,
                                    {"helps": [*trip.get("helps", []), entry]})
    trips.transaction(table, [update, {"ConditionCheck": trips.version_check(
        table, trips.request_key(trip["requestId"]), "request", request
    )}])
    return 201, update["Update"]["ExpressionAttributeValues"][":updated"]


def restock_request(trip, shelter_id, quantity):
    """The helping shelter gets the same number back, ahead of everyone else and already approved."""
    now = datetime.now(timezone.utc).replace(microsecond=0)
    end = (now + timedelta(hours=RESTOCK_HOURS)).isoformat()
    submission = {
        "shelterId": shelter_id, "blanketsNeeded": quantity, "blanketsOnHand": 0, "neededBy": end,
        "receivingStartsAt": now.isoformat(), "receivingEndsAt": end, "incomingDeliveries": [],
    }
    identifier = str(uuid4())
    return {**trips.request_key(identifier), "originalSubmission": submission, "request": {
        **submission, "requestId": identifier, "shortage": quantity, "status": "pending_dispatch",
        "version": 1, "confirmedAt": trips.now_epoch(), "autoDispatch": True, "priority": True,
        "restockFor": trip["shelterId"],
    }}


def collect(table, trip_id, operation_id, help_id, quantity):
    """The driver counts the blankets in. Zero means the shelter had none to give after all."""
    submission = {"action": "collect", "quantity": quantity, "helpId": help_id}
    key = trips.trip_key(trip_id)
    action_key = dict(key, sk=f"ACTION#{operation_id}")
    recorded = trips.get_item(table, action_key)
    if recorded:
        return trips.replay(recorded, submission)
    trip = trips.get_item(table, key)["trip"]
    entry = next((item for item in trip.get("helps", []) if item["helpId"] == help_id), None)
    if not entry or entry["status"] != "to_collect" or trip["status"] != "out_for_delivery":
        raise trips.TripConflict("There is nothing to collect here any more")
    if quantity > entry["quantity"]:
        raise trips.TripConflict(f"This shelter promised {int(entry['quantity'])}")

    changed = dict(entry, quantity=quantity, status="collected" if quantity else "cancelled")
    writes = []
    if quantity:
        restock = restock_request(trip, entry["shelterId"], quantity)
        changed["restockRequestId"] = restock["request"]["requestId"]
        writes.append(detours.put(table, restock))
        on_board = trip["onBoardQuantity"] + quantity
        writes.append({"ConditionCheck": {
            "TableName": table.name, "Key": trips.volunteer_key(trip["volunteerId"]),
            "ConditionExpression": "activeTripId = :trip AND #capacity >= :load",
            "ExpressionAttributeNames": {"#capacity": "capacity"},
            "ExpressionAttributeValues": {":trip": trip_id, ":load": on_board},
        }})
        trips.record_stop(table, trip, "collect", None, writes, shelter_id=entry["shelterId"])
    update = trips.versioned_update(table, key, "trip", trip, {
        "helps": [changed if item["helpId"] == help_id else item for item in trip["helps"]],
        "onBoardQuantity": trip["onBoardQuantity"] + quantity,
        "collectedQuantity": trip.get("collectedQuantity", 0) + quantity,
        **({"legStartedAt": trips.now_epoch(), "legShift": 0} if quantity else {}),
    })
    result = update["Update"]["ExpressionAttributeValues"][":updated"]
    try:
        trips.transaction(table, [update, detours.put(
            table, {**action_key, "submission": submission, "result": result}
        ), *writes])
    except trips.TripConflict:
        recorded = trips.get_item(table, action_key)
        if recorded:
            return trips.replay(recorded, submission)
        volunteer = trips.get_item(table, trips.volunteer_key(trip["volunteerId"]))
        if trip["onBoardQuantity"] + quantity > volunteer["capacity"]:
            raise trips.TripConflict("The vehicle is full. Make the drop-off first.") from None
        raise
    if quantity:
        try:
            dispatch.auto_dispatch(table, changed["restockRequestId"])
        except trips.TripConflict:
            pass  # The one-minute check picks it up, ahead of other requests.
    return 200, result
