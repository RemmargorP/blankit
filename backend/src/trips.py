"""Record pickup, delivery, and return as atomic, retryable stock movements."""

from datetime import datetime, timedelta, timezone


class TripConflict(Exception):
    """The requested movement cannot be applied to the current trip."""


def get_item(table, key):
    return table.get_item(Key=key, ConsistentRead=True).get("Item")


def trip_key(trip_id):
    return {"pk": f"TRIP#{trip_id}", "sk": "METADATA"}


def offer_key(trip_id, offer_id):
    return dict(trip_key(trip_id), sk=f"OFFER#{offer_id}")


def request_key(request_id):
    return {"pk": f"REQUEST#{request_id}", "sk": "METADATA"}


def volunteer_key(volunteer_id):
    return {"pk": f"VOLUNTEER#{volunteer_id}", "sk": "METADATA"}


def hub_key(hub_id):
    return {"pk": f"HUB#{hub_id}", "sk": "STOCK"}


def version_check(table, key, field, current):
    names = {"#record": field, "#version": "version"}
    condition = "attribute_not_exists(#record.#version)"
    values = {}
    if "version" in current:
        condition = "#record.#version = :version"
        values[":version"] = current["version"]
    check = {
        "TableName": table.name,
        "Key": key,
        "ConditionExpression": "attribute_exists(pk) AND " + condition,
        "ExpressionAttributeNames": names,
    }
    if values:
        check["ExpressionAttributeValues"] = values
    return check


def versioned_update(table, key, field, current, changes):
    update = version_check(table, key, field, current)
    update["UpdateExpression"] = "SET #record = :updated"
    update.setdefault("ExpressionAttributeValues", {})[":updated"] = dict(
        current, **changes, version=current.get("version", 0) + 1
    )
    return {"Update": update}


def transaction(table, writes):
    client = table.meta.client
    try:
        client.transact_write_items(TransactItems=writes)
    except client.exceptions.TransactionCanceledException as error:
        reasons = error.response.get("CancellationReasons", [])
        if any(reason.get("Code") not in {"None", "ConditionalCheckFailed", "TransactionConflict"}
               for reason in reasons):
            raise
        raise TripConflict("Stock, volunteer eligibility, or trip state changed. Refresh before retrying.") from error


DISPATCH_EXPIRY = "DISPATCH_EXPIRY"
CONFIRMATION_MAX_AGE = 15 * 60


def now_epoch():
    return int(datetime.now(timezone.utc).timestamp())


def trip_day(now=None):
    return (datetime.fromtimestamp(now if now is not None else now_epoch(), timezone.utc)
            + timedelta(hours=5, minutes=30)).date().isoformat()


def trips_today(volunteer, now=None):
    return int(volunteer.get("tripsToday", 0)) if volunteer.get("tripsTodayDate") == trip_day(now) else 0


def dispatch_expiry_key(trip):
    return {"pk": DISPATCH_EXPIRY, "sk": f"{int(trip['jobExpiresAt']):012d}#{trip['tripId']}"}


def asked_volunteers(trip):
    """The drivers this trip is holding: everyone still being asked, or the one who took it."""
    if trip.get("status") != "awaiting_acceptance":
        return [trip["volunteerId"]]
    declined = trip.get("declinedVolunteerIds", [])
    return [name for name in trip.get("askedVolunteerIds", [trip["volunteerId"]]) if name not in declined]


def release_volunteer(table, trip_id, volunteer_id):
    return {"Update": {
        "TableName": table.name,
        "Key": volunteer_key(volunteer_id),
        "UpdateExpression": "SET #availability = :available REMOVE activeTripId",
        "ConditionExpression": "activeTripId = :trip AND #availability = :busy",
        "ExpressionAttributeNames": {"#availability": "availability"},
        "ExpressionAttributeValues": {":trip": trip_id, ":available": "available", ":busy": "busy"},
    }}


def cancel_reservation(table, trip, status="cancelled"):
    """Prepare all writes that release a trip before any pickup."""
    if trip["status"] not in {"reserved", "awaiting_acceptance"}:
        raise TripConflict("Only a reserved trip can release its original reservation")
    stock = {"Update": {
        "TableName": table.name,
        "Key": hub_key(trip["hubId"]),
        "UpdateExpression": "SET #available = #available + :reserved, #reserved = #reserved - :reserved",
        "ConditionExpression": "attribute_exists(#available) AND #reserved >= :reserved",
        "ExpressionAttributeNames": {"#available": "available", "#reserved": "reserved"},
        "ExpressionAttributeValues": {":reserved": trip["reservedQuantity"]},
    }}
    changes = {"status": status}
    writes = [stock, *(release_volunteer(table, trip["tripId"], name) for name in asked_volunteers(trip))]
    if trip["status"] == "awaiting_acceptance":
        changes.update(jobStatus=status, decidedAt=now_epoch())
        writes.append({"Delete": {"TableName": table.name, "Key": dispatch_expiry_key(trip)}})
    return [versioned_update(table, trip_key(trip["tripId"]), "trip", trip, changes), *writes]


def extend_reservation(table, trip, shortage):
    """Hold more stock for a trip that has not loaded yet, up to what the driver can carry."""
    hub = get_item(table, hub_key(trip["hubId"]))
    volunteer = get_item(table, volunteer_key(trip["volunteerId"]))
    reserved = trip["reservedQuantity"]
    target = min(shortage, volunteer["capacity"], reserved + hub["available"])
    extra = target - reserved
    if extra <= 0:
        return []
    stock = {"Update": {
        "TableName": table.name,
        "Key": hub_key(trip["hubId"]),
        "UpdateExpression": "SET #available = #available - :extra, #reserved = #reserved + :extra",
        "ConditionExpression": "#available >= :extra",
        "ExpressionAttributeNames": {"#available": "available", "#reserved": "reserved"},
        "ExpressionAttributeValues": {":extra": extra},
    }}
    driver = {"ConditionCheck": {
        "TableName": table.name,
        "Key": volunteer_key(trip["volunteerId"]),
        "ConditionExpression": "activeTripId = :trip",
        "ExpressionAttributeValues": {":trip": trip["tripId"]},
    }}
    return [
        versioned_update(table, trip_key(trip["tripId"]), "trip", trip, {"reservedQuantity": target}),
        stock, driver,
    ]


def pickup(table, trip, request, quantity):
    now = now_epoch()
    if now - request.get("confirmedAt", 0) > CONFIRMATION_MAX_AGE:
        raise TripConflict("Shelter must reconfirm the request before pickup")
    if quantity >= 100 and now - request.get("phoneConfirmedAt", 0) > CONFIRMATION_MAX_AGE:
        raise TripConflict("Phone confirmation is required before loading 100 or more blankets")
    reserved = trip["reservedQuantity"]
    planned = min(reserved, request["shortage"])
    spare = min(planned // 20, 10)
    if quantity > planned + spare:
        raise TripConflict("Pickup exceeds the current shortage and allowed spares")

    stock = {"Update": {
        "TableName": table.name,
        "Key": hub_key(trip["hubId"]),
        "UpdateExpression": "SET #available = #available + :delta, #reserved = #reserved - :reserved",
        "ConditionExpression": "#reserved >= :reserved AND #available >= :extra",
        "ExpressionAttributeNames": {"#available": "available", "#reserved": "reserved"},
        "ExpressionAttributeValues": {
            ":reserved": reserved, ":delta": reserved - quantity, ":extra": max(0, quantity - reserved),
        },
    }}
    capacity = {"ConditionCheck": {
        "TableName": table.name,
        "Key": volunteer_key(trip["volunteerId"]),
        "ConditionExpression": "activeTripId = :trip AND #capacity >= :quantity",
        "ExpressionAttributeNames": {"#capacity": "capacity"},
        "ExpressionAttributeValues": {":trip": trip["tripId"], ":quantity": quantity},
    }}
    return (
        {"pickedUpQuantity": quantity, "onBoardQuantity": quantity, "deliveredQuantity": 0,
         "status": "out_for_delivery"},
        {"status": "out_for_delivery"},
        [stock, capacity],
    )


def dropoff(_table, trip, request, quantity):
    unallocated = trip["onBoardQuantity"] - trip.get("detourReservedQuantity", 0)
    if quantity > min(unallocated, request["shortage"]):
        raise TripConflict("Drop-off exceeds stock on board or the shelter's remaining shortage")
    shortage = request["shortage"] - quantity
    # Blankets collected from a nearby shelter left the vehicle with this drop-off.
    helps = {"helps": [dict(item, status="delivered") if item["status"] == "collected" else item
                       for item in trip["helps"]]} if trip.get("helps") else {}
    return (
        {"onBoardQuantity": trip["onBoardQuantity"] - quantity,
         "deliveredQuantity": trip["deliveredQuantity"] + quantity, **helps},
        {"shortage": shortage, "blanketsDelivered": request.get("blanketsDelivered", 0) + quantity,
         "status": "partially_delivered" if shortage else "delivered"},
        [],
    )


def detour_dropoff(table, trip, _primary, quantity, offer_id):
    if trip.get("activeOfferId") != offer_id:
        raise TripConflict("This trip has no active assignment for that offer")
    key = offer_key(trip["tripId"], offer_id)
    item = get_item(table, key)
    if not item or item["offer"]["status"] != "accepted":
        raise TripConflict("The volunteer must accept the detour before delivering")
    offer = item["offer"]
    target_key = request_key(offer["targetRequestId"])
    target = get_item(table, target_key)["request"]
    if target.get("activeOfferId") != offer_id or quantity > min(
        trip["onBoardQuantity"], trip["detourReservedQuantity"], target["shortage"]
    ):
        raise TripConflict("Drop-off exceeds accepted detour stock or the shelter's remaining shortage")

    remaining = trip["detourReservedQuantity"] - quantity
    shortage = target["shortage"] - quantity
    trip_changes = {
        "onBoardQuantity": trip["onBoardQuantity"] - quantity,
        "deliveredQuantity": trip["deliveredQuantity"] + quantity,
        "detourReservedQuantity": remaining,
    }
    target_changes = {"shortage": shortage, "blanketsDelivered": target.get("blanketsDelivered", 0) + quantity}
    offer_changes = {"remainingQuantity": remaining}
    if not remaining:
        trip_changes["activeOfferId"] = None
        target_changes.update(
            activeOfferId=None, detourTripId=None, status="pending_dispatch" if shortage else "delivered"
        )
        offer_changes["status"] = "completed"
    return trip_changes, {}, [
        versioned_update(table, key, "offer", offer, offer_changes),
        versioned_update(table, target_key, "request", target, target_changes),
    ]


def check_in(table, trip, request, quantity):
    if trip.get("activeOfferId"):
        raise TripConflict("Resolve the active detour before checking in")
    if any(item["status"] == "to_collect" for item in trip.get("helps", [])):
        raise TripConflict("Collect the blankets promised by the nearby shelter first")
    if quantity != trip["onBoardQuantity"]:
        raise TripConflict("Check-in quantity must match the remaining stock on board")
    key = volunteer_key(trip["volunteerId"])
    volunteer = get_item(table, key)
    if volunteer is None or volunteer.get("activeTripId") != trip["tripId"]:
        raise TripConflict("This trip is no longer assigned to the volunteer")

    now = now_epoch()
    consecutive = volunteer.get("consecutiveTrips", 0)
    cooldown_due = consecutive + 1 >= 2
    cooldown_until = int(datetime.now(timezone.utc).timestamp()) + 15 * 60 if cooldown_due else 0
    release = {"Update": {
        "TableName": table.name,
        "Key": key,
        "UpdateExpression": (
            "SET #availability = :available, consecutiveTrips = :count, cooldownUntil = :cooldown, "
            "tripsToday = :daily, tripsTodayDate = :day "
            "REMOVE activeTripId"
        ),
        "ConditionExpression": (
            "activeTripId = :trip AND (attribute_not_exists(consecutiveTrips) OR consecutiveTrips = :previous)"
        ),
        "ExpressionAttributeNames": {"#availability": "availability"},
        "ExpressionAttributeValues": {
            ":trip": trip["tripId"], ":available": "available", ":count": 0 if cooldown_due else consecutive + 1,
            ":cooldown": cooldown_until, ":previous": consecutive,
            ":daily": trips_today(volunteer, now) + 1, ":day": trip_day(now),
        },
    }}
    stock = {"Update": {
        "TableName": table.name,
        "Key": hub_key(trip["hubId"]),
        "UpdateExpression": "SET #available = #available + :returned",
        "ConditionExpression": "attribute_exists(#available)",
        "ExpressionAttributeNames": {"#available": "available"},
        "ExpressionAttributeValues": {":returned": quantity},
    }}
    if request["blanketsNeeded"] == 0 or request["status"] == "cancelled":
        status = "cancelled"
    elif request["shortage"]:
        status = "delivery_incomplete"
    else:
        status = "delivered" if request.get("blanketsDelivered", 0) else "no_shortage"
    return (
        {"returnedQuantity": quantity, "onBoardQuantity": 0, "status": "completed"},
        {"status": status},
        [release, stock],
    )


MOVEMENTS = {
    "pickup": ("reserved", pickup),
    "dropoffs": ("out_for_delivery", dropoff),
    "hub-check-in": ("out_for_delivery", check_in),
}


def replay(action_record, submission):
    if action_record["submission"] != submission:
        return 409, {"message": "operationId is already in use for this trip"}
    return 200, action_record["result"]


def record_stop(table, trip, action, offer_id, writes, shelter_id=None):
    """Update the volunteer marker and next dispatch origin with the stock movement."""
    if shelter_id:
        stop = get_item(table, {"pk": "SHELTER#" + shelter_id, "sk": "METADATA"})
    elif action == "dropoffs":
        shelter_id = trip["shelterId"]
        if offer_id:
            shelter_id = get_item(table, offer_key(trip["tripId"], offer_id))["offer"]["shelterId"]
        stop = get_item(table, {"pk": "SHELTER#" + shelter_id, "sk": "METADATA"})
    else:
        stop = get_item(table, hub_key(trip["hubId"]))
    if not stop or "latitudeE6" not in stop:
        return
    key = volunteer_key(trip["volunteerId"])
    for write in writes:
        update = write.get("Update") or write.get("ConditionCheck")
        if update and update["Key"] == key:
            if "ConditionCheck" in write:
                write["Update"] = write.pop("ConditionCheck")
            break
    else:
        update = {"TableName": table.name, "Key": key, "ConditionExpression": "activeTripId = :trip",
                  "ExpressionAttributeValues": {":trip": trip["tripId"]}}
        writes.append({"Update": update})
    location = "#loc = :loc, latitudeE6 = :lat, longitudeE6 = :lon"
    expression = update.get("UpdateExpression", "")
    update["UpdateExpression"] = ("SET " + location + ", " + expression[4:]) if expression else "SET " + location
    update.setdefault("ExpressionAttributeNames", {})["#loc"] = "location"
    update["ExpressionAttributeValues"].update({":loc": stop["location"], ":lat": stop["latitudeE6"], ":lon": stop["longitudeE6"]})


def record_movement(table, trip_id, operation_id, action, quantity, offer_id=None):
    submission = {"action": action, "quantity": quantity}
    if offer_id is not None:
        submission["offerId"] = offer_id
    key = trip_key(trip_id)
    action_key = dict(key, sk=f"ACTION#{operation_id}")
    recorded = get_item(table, action_key)
    if recorded:
        return replay(recorded, submission)

    item = get_item(table, key)
    if item is None:
        return 404, {"message": "Trip not found"}

    trip = item["trip"]
    try:
        required_status, move = MOVEMENTS[action]
        if trip["status"] != required_status:
            raise TripConflict(f"This movement requires a trip with status {required_status}")
        shelter_request_key = request_key(trip["requestId"])
        request_item = get_item(table, shelter_request_key)
        if request_item is None or request_item["request"].get("tripId") != trip_id:
            raise TripConflict("The shelter request is no longer assigned to this trip")
        request = request_item["request"]

        if offer_id is None:
            trip_changes, request_changes, stock_writes = move(table, trip, request, quantity)
        else:
            trip_changes, request_changes, stock_writes = detour_dropoff(table, trip, request, quantity, offer_id)
        trip_changes.update(legStartedAt=now_epoch(), legShift=0)
        record_stop(table, trip, action, offer_id, stock_writes)
        trip_write = versioned_update(table, key, "trip", trip, trip_changes)
        result = trip_write["Update"]["ExpressionAttributeValues"][":updated"]
        request_write = versioned_update(table, shelter_request_key, "request", request, request_changes)
        transaction(table, [
            trip_write, request_write,
            {"Put": {
                "TableName": table.name,
                "Item": {**action_key, "submission": submission, "result": result},
                "ConditionExpression": "attribute_not_exists(pk)",
            }},
            *stock_writes,
        ])
    except TripConflict as error:
        recorded = get_item(table, action_key)
        if recorded:
            return replay(recorded, submission)
        return 409, {"message": str(error)}
    return 200, result
