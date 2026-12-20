"""Handle shelter requests and trips from API Gateway HTTP API."""

import base64
import binascii
import json
import os
import re
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from functools import lru_cache
from uuid import UUID, uuid4

if __package__:
    from . import activity, board, browser_auth, demo_reset, detours, dispatch, driving, password_login, supply, trips, urgent
else:
    import board
    import browser_auth
    import demo_reset
    import detours
    import trips
    import activity
    import dispatch
    import driving
    import password_login
    import supply
    import urgent


@lru_cache(maxsize=1)
def request_table():
    import boto3

    return boto3.resource("dynamodb").Table(os.environ["BLANKET_RUN_TABLE"])


def response(status_code, payload):
    def encode_quantity(value):
        if isinstance(value, Decimal) and value == value.to_integral_value():
            return int(value)
        raise TypeError(f"Unsupported response value: {type(value).__name__}")

    return {
        "statusCode": status_code,
        "headers": {"content-type": "application/json"},
        "body": json.dumps(payload, default=encode_quantity),
    }


def read_body(event):
    body = event.get("body")
    if not isinstance(body, str):
        raise ValueError("A JSON object is required")
    try:
        if event.get("isBase64Encoded"):
            body = base64.b64decode(body, validate=True).decode("utf-8")
        payload = json.loads(body)
    except (binascii.Error, RecursionError, ValueError) as error:
        raise ValueError("Invalid JSON body") from error
    if not isinstance(payload, dict):
        raise ValueError("A JSON object is required")
    return payload


def request_id(value, label="requestId"):
    if isinstance(value, str):
        try:
            normalized = str(UUID(value))
        except ValueError:
            pass
        else:
            if normalized == value.lower():
                return normalized
    raise ValueError(f"{label} must be a UUID")


def quantity(value, label, minimum=0):
    if type(value) is not int or not minimum <= value <= 1_000_000:
        raise ValueError(f"{label} must be a whole number from {minimum} to 1000000")
    return value


def timestamp(value, label):
    if isinstance(value, str) and "T" in value:
        try:
            parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
            if parsed.utcoffset() is not None:
                return parsed.astimezone(timezone.utc)
        except (OverflowError, ValueError):
            pass
    raise ValueError(f"{label} must be an ISO 8601 date and time with a UTC offset")


def entity_id(value, label):
    if not isinstance(value, str) or not re.fullmatch(
        r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", value
    ):
        raise ValueError(f"{label} must be a short identifier")
    return value


def validate_submission(payload, *, minimum_needed=1):
    shelter_id = entity_id(payload.get("shelterId"), "shelterId")

    needed = quantity(payload.get("blanketsNeeded"), "blanketsNeeded", minimum=minimum_needed)
    on_hand = quantity(payload.get("blanketsOnHand"), "blanketsOnHand")
    deadline = timestamp(payload.get("neededBy"), "neededBy")
    start = timestamp(payload.get("receivingStartsAt"), "receivingStartsAt")
    end = timestamp(payload.get("receivingEndsAt"), "receivingEndsAt")
    if start >= end or start > deadline:
        raise ValueError("The receiving window must have time available by the deadline")

    incoming = payload.get("incomingDeliveries", [])
    if not isinstance(incoming, list) or len(incoming) > 50:
        raise ValueError("incomingDeliveries must be an array of at most 50 deliveries")

    deliveries = []
    incoming_by_deadline = 0
    for delivery in incoming:
        if not isinstance(delivery, dict):
            raise ValueError("Each incoming delivery must be an object")
        blankets = quantity(delivery.get("quantity"), "incoming delivery quantity", minimum=1)
        expected_at = timestamp(delivery.get("expectedAt"), "expectedAt")
        deliveries.append({"quantity": blankets, "expectedAt": expected_at.isoformat()})
        if expected_at <= deadline:
            incoming_by_deadline += blankets
    deliveries.sort(key=lambda delivery: (delivery["expectedAt"], delivery["quantity"]))

    submission = {
        "shelterId": shelter_id,
        "blanketsNeeded": needed,
        "blanketsOnHand": on_hand,
        "neededBy": deadline.isoformat(),
        "receivingStartsAt": start.isoformat(),
        "receivingEndsAt": end.isoformat(),
        "incomingDeliveries": deliveries,
    }
    return submission, max(0, needed - on_hand - incoming_by_deadline)


def create_request(event):
    payload = read_body(event)
    identifier = request_id(payload.get("requestId"))
    submission, shortage = validate_submission(payload)
    table = request_table()
    key = {"pk": f"REQUEST#{identifier}", "sk": "METADATA"}
    request = {
        "requestId": identifier,
        **submission,
        "shortage": shortage,
        "status": "pending_dispatch" if shortage else "no_shortage",
        "version": 1,
        "confirmedAt": trips.now_epoch(),
    }
    try:
        table.put_item(
            Item={**key, "originalSubmission": submission, "request": request},
            ConditionExpression="attribute_not_exists(pk)",
        )
    except table.meta.client.exceptions.ConditionalCheckFailedException:
        existing = table.get_item(Key=key, ConsistentRead=True).get("Item")
        if existing and existing["originalSubmission"] == submission:
            return response(200, existing["request"])
        return response(409, {"message": "requestId is already in use"})
    return response(201, request)


def get_request(event):
    identifier = request_id((event.get("pathParameters") or {}).get("requestId"))
    result = request_table().get_item(
        Key={"pk": f"REQUEST#{identifier}", "sk": "METADATA"}, ConsistentRead=True
    )
    if "Item" not in result:
        return response(404, {"message": "Shelter request not found"})
    return response(200, result["Item"]["request"])


EDITABLE_REQUEST_FIELDS = {
    "blanketsNeeded", "blanketsOnHand", "incomingDeliveries",
    "neededBy", "receivingStartsAt", "receivingEndsAt",
}


def revision_submission(current, payload):
    # DynamoDB represents stored numeric quantities as Decimal. Convert those
    # values back to integers before validating them with the new JSON fields.
    merged = {
        "shelterId": current["shelterId"],
        "blanketsNeeded": int(current["blanketsNeeded"]),
        "blanketsOnHand": int(current["blanketsOnHand"]),
        "incomingDeliveries": [
            {"quantity": int(delivery["quantity"]), "expectedAt": delivery["expectedAt"]}
            for delivery in current["incomingDeliveries"]
        ],
        "neededBy": current["neededBy"],
        "receivingStartsAt": current["receivingStartsAt"],
        "receivingEndsAt": current["receivingEndsAt"],
    }
    merged.update({key: payload[key] for key in EDITABLE_REQUEST_FIELDS if key in payload})
    return validate_submission(merged, minimum_needed=0)


def revise_request(event):
    identifier = request_id((event.get("pathParameters") or {}).get("requestId"))
    payload = read_body(event)
    unknown_fields = payload.keys() - EDITABLE_REQUEST_FIELDS - {"expectedVersion", "confirmBulkReduction", "urgent"}
    if unknown_fields:
        raise ValueError("Unsupported request edit fields: " + ", ".join(sorted(unknown_fields)))
    if not payload.keys() & (EDITABLE_REQUEST_FIELDS | {"urgent"}):
        raise ValueError("Provide at least one editable request field")
    expected_version = quantity(payload.get("expectedVersion"), "expectedVersion", minimum=1)
    confirmed = payload.get("confirmBulkReduction", False)
    if type(confirmed) is not bool:
        raise ValueError("confirmBulkReduction must be a boolean")
    if type(payload.get("urgent", False)) is not bool:
        raise ValueError("urgent must be a boolean")
    table = request_table()
    key = trips.request_key(identifier)
    item = trips.get_item(table, key)
    if not item:
        return response(404, {"message": "Shelter request not found"})
    current = item["request"]
    submission, shortage = revision_submission(current, payload)
    delivered = current.get("blanketsDelivered", 0)
    shortage = max(0, shortage - delivered)
    needed = submission["blanketsNeeded"]
    original_need = current["blanketsNeeded"]
    is_urgent = payload.get("urgent", current.get("urgent", False))
    unchanged = all(current.get(key) == value for key, value in submission.items()) and (
        is_urgent == current.get("urgent", False)
    )
    needs_repair = (
        (needed == 0 and current["status"] != "cancelled")
        or (shortage == 0 and current["status"] == "assigned")
    )
    if unchanged and current["status"] != "detour_unassigned" and not needs_repair:
        return response(200, current)
    if expected_version != current["version"]:
        raise trips.TripConflict("The request version changed. Refresh the request before revising it.")
    if current.get("activeOfferId"):
        raise trips.TripConflict("Resolve the active detour before changing this request")
    if not confirmed and original_need - needed >= 100 and needed * 2 <= original_need:
        return response(409, {"message": "Confirm the bulk reduction", "manualReviewRequired": True})

    status = "cancelled" if needed == 0 else ("pending_dispatch" if shortage else "no_shortage")
    other_writes = []
    if current.get("tripId"):
        trip = trips.get_item(table, trips.trip_key(current["tripId"]))["trip"]
        if trip["status"] == "completed":
            # Repair older cancelled requests incorrectly marked delivered at check-in.
            if not (unchanged and needed == 0):
                raise trips.TripConflict("Create a new request to change demand after the trip is complete")
        if trip["status"] == "awaiting_acceptance":
            # A changed shortage invalidates the pending offer and releases its hold.
            other_writes = trips.cancel_reservation(table, trip)
            submission.update(tripId=None, hubId=None, volunteerId=None, attemptedVolunteerIds=[], nextDispatchAt=0)
        elif trip["status"] == "reserved":
            if shortage:
                status = "assigned"
                other_writes = trips.extend_reservation(table, trip, shortage)
            else:
                other_writes = trips.cancel_reservation(table, trip)
        elif trip["status"] == "out_for_delivery" and needed:
            status = "out_for_delivery" if shortage else ("delivered" if delivered else "no_shortage")
        if trip["status"] == "out_for_delivery" and urgent.waiting(trip) and (
            shortage <= trip["onBoardQuantity"] - trip.get("detourReservedQuantity", 0)
        ):
            # What is on board now covers it, so the nearby shelter keeps its blankets.
            other_writes = [trips.versioned_update(table, trips.trip_key(trip["tripId"]), "trip", trip, {
                "helps": [dict(entry, status="cancelled") if entry["status"] == "to_collect" else entry
                          for entry in trip["helps"]],
            })]
    update = trips.versioned_update(
        table, key, "request", current, dict(submission, shortage=shortage, status=status, urgent=is_urgent,
                                             confirmedAt=trips.now_epoch(), phoneConfirmedAt=0)
    )
    trips.transaction(table, [update, *other_writes])
    return response(200, update["Update"]["ExpressionAttributeValues"][":updated"])


def reservation_retry(table, request, hub_id, volunteer_id):
    if request.get("hubId") != hub_id or request.get("volunteerId") != volunteer_id:
        return response(409, {"message": "This request already has a different assignment"})
    result = table.get_item(
        Key={"pk": f"TRIP#{request['tripId']}", "sk": "METADATA"}, ConsistentRead=True
    )
    return response(200, result["Item"]["trip"])


def check_dispatch_time(table, request, hub_id, volunteer_id):
    hub = trips.get_item(table, trips.hub_key(hub_id))
    volunteer = trips.get_item(table, trips.volunteer_key(volunteer_id))
    shelter = trips.get_item(table, {"pk": f"SHELTER#{request['shelterId']}", "sk": "METADATA"})
    if not all(
        item and isinstance(item.get("location"), dict)
        and all(type(item["location"].get(axis)) in (int, Decimal) for axis in ("x", "y"))
        for item in (hub, volunteer, shelter)
    ):
        raise trips.TripConflict("The hub, volunteer and shelter need locations for dispatch")

    if shelter.get("serviceHubId", hub_id) != hub_id:
        raise trips.TripConflict("Choose the serving hub for this shelter")

    def grid_units(start, end):
        return abs(start["x"] - end["x"]) + abs(start["y"] - end["y"])

    minutes_per_unit = hub.get("travelMinutesPerGridUnit", 2)
    if type(minutes_per_unit) not in (int, Decimal) or minutes_per_unit <= 0:
        raise trips.TripConflict("The selected hub needs a positive simulated travel rate")
    travel_minutes = (
        grid_units(volunteer["location"], hub["location"])
        + grid_units(hub["location"], shelter["location"])
    ) * minutes_per_unit
    earliest_arrival = datetime.now(timezone.utc) + timedelta(minutes=float(travel_minutes))
    # A volunteer arriving before the receiving window opens can wait there.
    earliest_delivery = max(earliest_arrival, timestamp(request["receivingStartsAt"], "receivingStartsAt"))
    last_delivery = min(
        timestamp(request["receivingEndsAt"], "receivingEndsAt"), timestamp(request["neededBy"], "neededBy")
    )
    if earliest_delivery > last_delivery:
        raise trips.TripConflict("The selected volunteer cannot reach the shelter within its receiving window and deadline")


def reserve_request(event):
    identifier = request_id((event.get("pathParameters") or {}).get("requestId"))
    payload = read_body(event)
    hub_id = entity_id(payload.get("hubId"), "hubId")
    volunteer_id = entity_id(payload.get("volunteerId"), "volunteerId")

    table = request_table()
    key = {"pk": f"REQUEST#{identifier}", "sk": "METADATA"}
    existing = table.get_item(Key=key, ConsistentRead=True).get("Item")
    if existing is None:
        return response(404, {"message": "Shelter request not found"})
    request = existing["request"]
    if request["status"] in {"cancelled", "no_shortage"}:
        return response(409, {"message": "This request has no shortage available to reserve"})
    if request.get("tripId"):
        previous = trips.get_item(table, trips.trip_key(request["tripId"]))
        if previous is None:
            raise trips.TripConflict("The request's previous trip could not be found")
        if previous["trip"]["status"] not in {"cancelled", "declined", "expired"}:
            return reservation_retry(table, request, hub_id, volunteer_id)
    if request["status"] != "pending_dispatch" or request["shortage"] <= 0:
        return response(409, {"message": "This request has no shortage available to reserve"})

    check_dispatch_time(table, request, hub_id, volunteer_id)
    load = request["shortage"]
    trip_id = str(uuid4())
    trip = {
        "tripId": trip_id,
        "requestId": identifier,
        "shelterId": request["shelterId"],
        "hubId": hub_id,
        "volunteerId": volunteer_id,
        "reservedQuantity": load,
        "status": "reserved",
    }
    assigned = dict(
        request, tripId=trip_id, hubId=hub_id, volunteerId=volunteer_id,
        status="assigned", version=request["version"] + 1,
    )
    client = table.meta.client
    try:
        client.transact_write_items(TransactItems=[
            {"Update": {
                "TableName": table.name,
                "Key": key,
                "UpdateExpression": "SET #request = :assigned",
                "ConditionExpression": "#request.#version = :version AND #request.#status = :pending",
                "ExpressionAttributeNames": {
                    "#request": "request", "#version": "version", "#status": "status",
                },
                "ExpressionAttributeValues": {
                    ":assigned": assigned, ":version": request["version"], ":pending": "pending_dispatch",
                },
            }},
            {"Update": {
                "TableName": table.name,
                "Key": {"pk": f"HUB#{hub_id}", "sk": "STOCK"},
                "UpdateExpression": "SET #available = #available - :load ADD #reserved :load",
                "ConditionExpression": "#available >= :load",
                "ExpressionAttributeNames": {"#available": "available", "#reserved": "reserved"},
                "ExpressionAttributeValues": {":load": load},
            }},
            {"Update": {
                "TableName": table.name,
                "Key": {"pk": f"VOLUNTEER#{volunteer_id}", "sk": "METADATA"},
                "UpdateExpression": "SET activeTripId = :trip, #availability = :busy",
                "ConditionExpression": (
                    "#availability = :free AND #capacity >= :load AND attribute_not_exists(activeTripId) "
                    "AND (attribute_not_exists(cooldownUntil) OR cooldownUntil <= :now) "
                    "AND (attribute_not_exists(onShift) OR onShift = :on)"
                ),
                "ExpressionAttributeNames": {"#availability": "availability", "#capacity": "capacity"},
                "ExpressionAttributeValues": {
                    ":trip": trip_id, ":busy": "busy", ":free": "available", ":load": load,
                    ":now": int(datetime.now(timezone.utc).timestamp()), ":on": True,
                },
            }},
            {"Put": {
                "TableName": table.name,
                "Item": {"pk": f"TRIP#{trip_id}", "sk": "METADATA", "trip": trip},
                "ConditionExpression": "attribute_not_exists(pk)",
            }},
        ])
    except client.exceptions.TransactionCanceledException as error:
        reasons = error.response.get("CancellationReasons", [])
        if any(reason.get("Code") not in {"None", "ConditionalCheckFailed", "TransactionConflict"}
               for reason in reasons):
            raise
        current = table.get_item(Key=key, ConsistentRead=True).get("Item")
        if current and current["request"].get("tripId") and current["request"]["status"] not in {
            "pending_dispatch", "cancelled", "no_shortage",
        }:
            return reservation_retry(table, current["request"], hub_id, volunteer_id)
        return response(409, {"message": "Reservation unavailable. Check hub stock and volunteer availability."})
    return response(201, trip)


def trip_route(event, route):
    trip_id = request_id((event.get("pathParameters") or {}).get("tripId"), "tripId")
    table = request_table()
    if route == "GET /trips/{tripId}":
        item = trips.get_item(table, trips.trip_key(trip_id))
        return response(200, item["trip"]) if item else response(404, {"message": "Trip not found"})

    action = route.rsplit("/", 1)[1]
    payload = read_body(event)
    operation_id = request_id(payload.get("operationId"), "operationId")
    count = quantity(payload.get("quantity"), "quantity", minimum=1 if action == "dropoffs" else 0)
    offer_id = None
    if "offerId" in payload:
        if action != "dropoffs":
            raise ValueError("offerId applies only to drop-offs")
        offer_id = request_id(payload["offerId"], "offerId")
    return response(*trips.record_movement(table, trip_id, operation_id, action, count, offer_id))


def offer_route(event, route):
    parameters = event.get("pathParameters") or {}
    trip_id = request_id(parameters.get("tripId"), "tripId")
    table = request_table()
    if route == "POST /trips/{tripId}/offers":
        payload = read_body(event)
        offer_id = request_id(payload.get("offerId"), "offerId")
        position = payload.get("position")
        if not isinstance(position, dict):
            raise ValueError("position must contain grid coordinates x and y")
        requeue = payload.get("requeueOnFailure", False)
        if type(requeue) is not bool:
            raise ValueError("requeueOnFailure must be a boolean")
        return response(*detours.create_offer(table, trip_id, offer_id, {
            "targetRequestId": request_id(payload.get("targetRequestId"), "targetRequestId"),
            "quantity": quantity(payload.get("quantity"), "quantity", minimum=1),
            "position": {"x": quantity(position.get("x"), "x"), "y": quantity(position.get("y"), "y")},
            "requeueOnFailure": requeue,
        }))

    offer_id = request_id(parameters.get("offerId"), "offerId")
    decision = None if route.startswith("GET") else route.rsplit("/", 1)[1]
    return response(*detours.resolve_offer(table, trip_id, offer_id, decision))


def confirm_request(event):
    identifier = request_id((event.get("pathParameters") or {}).get("requestId"))
    payload = read_body(event)
    expected = quantity(payload.get("expectedVersion"), "expectedVersion", minimum=1)
    phone = payload.get("phoneConfirmed", False)
    if type(phone) is not bool:
        raise ValueError("phoneConfirmed must be a boolean")
    table = request_table()
    current = trips.get_item(table, trips.request_key(identifier))["request"]
    if current["version"] != expected:
        raise trips.TripConflict("The request changed. Refresh before confirming.")
    changes = {"confirmedAt": trips.now_epoch()}
    if phone:
        changes["phoneConfirmedAt"] = changes["confirmedAt"]
    update = trips.versioned_update(table, trips.request_key(identifier), "request", current, changes)
    trips.transaction(table, [update])
    return response(200, update["Update"]["ExpressionAttributeValues"][":updated"])


def shift_route(event, volunteer_id):
    payload = read_body(event)
    if type(payload.get("onShift")) is not bool:
        raise ValueError("onShift must be a boolean")
    table = request_table()
    key = trips.volunteer_key(volunteer_id)
    on_shift = payload["onShift"]
    try:
        result = table.update_item(
            Key=key, UpdateExpression="SET onShift = :enabled, #availability = :availability",
            ConditionExpression="attribute_exists(pk) AND attribute_not_exists(activeTripId)",
            ExpressionAttributeNames={"#availability": "availability"},
            ExpressionAttributeValues={":enabled": on_shift, ":availability": "available" if on_shift else "unavailable"},
            ReturnValues="ALL_NEW",
        )["Attributes"]
    except table.meta.client.exceptions.ConditionalCheckFailedException:
        raise trips.TripConflict("Finish the active trip before changing shift") from None
    return response(200, dict(board.fields(result, board.CATALOG_FIELDS["volunteers"]),
                              tripsToday=trips.trips_today(result)))


def end_rest(table, volunteer_id):
    """The driver chooses to take jobs again before the 15-minute rest is over."""
    table.update_item(
        Key=trips.volunteer_key(volunteer_id),
        UpdateExpression="SET cooldownUntil = :none",
        ConditionExpression="attribute_exists(pk)",
        ExpressionAttributeValues={":none": 0},
    )
    return response(200, {"volunteerId": volunteer_id, "cooldownUntil": 0})


def surplus_position(table, trip):
    shelter = trips.get_item(table, {"pk": f"SHELTER#{trip['shelterId']}", "sk": "METADATA"})
    if not shelter:
        raise trips.TripConflict("The source shelter location is missing")
    return shelter["location"]


def list_surplus(table, shelter_id):
    result = []
    target = {"shelterId": shelter_id}
    for item in board.scan_items(table):
        trip = item.get("trip")
        if not trip or trip["status"] != "out_for_delivery" or trip.get("activeOfferId"):
            continue
        if trip["shelterId"] == shelter_id:
            continue
        primary = detours.primary_request(table, trip)
        if board.is_test_record(primary, primary["shelterId"]) != board.is_test_record(target, shelter_id):
            continue
        if board.is_test_record(target, shelter_id) and not trip["shelterId"].endswith("-" + shelter_id.rsplit("-", 1)[-1]):
            continue
        spare = trip["onBoardQuantity"] - primary["shortage"]
        if spare <= 0:
            continue
        position = surplus_position(table, trip)
        extra = detours.added_minutes(table, trip, primary, target, position)
        if extra <= 5:
            result.append({"tripId": trip["tripId"], "quantity": spare, "addedMinutes": extra,
                           "position": position})
    return sorted(result, key=lambda entry: (entry["addedMinutes"], -entry["quantity"], entry["tripId"]))


def claim_surplus(event, shelter_id):
    payload = read_body(event)
    identifier = request_id(payload.get("requestId"))
    offer_id = request_id(payload.get("offerId"), "offerId")
    trip_id = request_id((event.get("pathParameters") or {}).get("tripId"), "tripId")
    count = quantity(payload.get("quantity"), "quantity", minimum=1)
    requeue = payload.get("requeueOnFailure", False)
    if type(requeue) is not bool:
        raise ValueError("requeueOnFailure must be a boolean")
    table = request_table()
    trip_item = trips.get_item(table, trips.trip_key(trip_id))
    if not trip_item:
        return response(404, {"message": "Trip not found"})
    trip = trip_item["trip"]
    if board.is_test_record(trip, trip["shelterId"]) != board.is_test_record({}, shelter_id):
        return response(404, {"message": "Trip not found"})
    if board.is_test_record({}, shelter_id) and not trip["shelterId"].endswith("-" + shelter_id.rsplit("-", 1)[-1]):
        return response(404, {"message": "Trip not found"})
    now = datetime.now(timezone.utc)
    key = trips.request_key(identifier)
    existing = trips.get_item(table, key)
    defaults = existing["originalSubmission"] if existing else {
        "receivingStartsAt": now.isoformat(), "receivingEndsAt": (now + timedelta(hours=2)).isoformat(),
        "neededBy": (now + timedelta(hours=2)).isoformat(),
    }
    submission, shortage = validate_submission({
        "shelterId": shelter_id, "blanketsNeeded": count, "blanketsOnHand": 0,
        "incomingDeliveries": [], **{field: payload.get(field, defaults[field]) for field in
        ("receivingStartsAt", "receivingEndsAt", "neededBy")},
    })
    if existing and existing["originalSubmission"] != submission:
        raise trips.TripConflict("Claim requestId is already in use")
    if not existing and not dispatch.within_window(submission, 0, trips.now_epoch()):
        raise trips.TripConflict("The receiving window has ended")
    target = {**key, "originalSubmission": submission, "request": {
        **submission, "requestId": identifier, "shortage": shortage, "status": "pending_dispatch",
        "version": 1, "confirmedAt": trips.now_epoch(), "autoDispatch": requeue,
    }}
    offer = {"targetRequestId": identifier, "quantity": count, "position": surplus_position(table, trip),
             "requeueOnFailure": requeue}
    # Existing offers replay atomically; a pre-existing unrelated request is rejected.
    return response(*detours.create_offer(table, trip_id, offer_id, offer, new_target=target))


def help_route(event, shelter_id):
    payload = read_body(event)
    return response(*urgent.promise(
        request_table(), request_id((event.get("pathParameters") or {}).get("tripId"), "tripId"), shelter_id,
        request_id(payload.get("helpId"), "helpId"), quantity(payload.get("quantity"), "quantity", minimum=1),
    ))


def collect_route(event):
    payload = read_body(event)
    return response(*urgent.collect(
        request_table(), request_id((event.get("pathParameters") or {}).get("tripId"), "tripId"),
        request_id(payload.get("operationId"), "operationId"), request_id(payload.get("helpId"), "helpId"),
        quantity(payload.get("quantity"), "quantity"),
    ))


def stock_ask_route(event, route, hub_id):
    payload = read_body(event)
    table = request_table()
    if route == "POST /stock-asks":
        return response(*supply.create(table, hub_id, request_id(payload.get("askId"), "askId"),
                                       quantity(payload.get("quantity"), "quantity", minimum=1)))
    ask_id = request_id((event.get("pathParameters") or {}).get("askId"), "askId")
    return response(*supply.answer(table, hub_id, entity_id(payload.get("hubId"), "hubId"), ask_id,
                                   route.rsplit("/", 1)[1]))


def handle_api_route(event, _context):
    route = event.get("routeKey")
    if route is None and event.get("action") == "expireDetourOffers":
        table = request_table()
        result = detours.expire_due(table)
        expired, retried = dispatch.expire_and_retry(table)
        for trip in expired:
            activity.record(table, "system", "scheduler", "dispatch expired", 200,
                            {"tripId": trip["tripId"], "requestId": trip["requestId"]})
        if expired or retried:
            result.update(jobsExpired=len(expired), jobsRetried=retried)
        return result
    try:
        if route == "POST /requests":
            return create_request(event)
        if route == "GET /requests/{requestId}":
            return get_request(event)
        if route == "PATCH /requests/{requestId}":
            return revise_request(event)
        if route == "POST /requests/{requestId}/dispatch":
            return reserve_request(event)
        if route == "POST /requests/{requestId}/auto-dispatch":
            return response(*dispatch.auto_dispatch(request_table(), request_id(event["pathParameters"]["requestId"])))
        if route == "POST /trips/{tripId}/advance":
            return response(*driving.advance(request_table(), request_id(event["pathParameters"]["tripId"], "tripId")))
        if route == "POST /trips/{tripId}/collect":
            return collect_route(event)
        if route == "POST /requests/{requestId}/confirm":
            return confirm_request(event)
        if route in {"POST /trips/{tripId}/accept", "POST /trips/{tripId}/decline"}:
            return response(*dispatch.decide(request_table(), request_id(event["pathParameters"]["tripId"], "tripId"),
                                             route.rsplit("/", 1)[1], browser_auth.principal(event)[1]))
        if route in {
            "GET /trips/{tripId}",
            "POST /trips/{tripId}/pickup",
            "POST /trips/{tripId}/dropoffs",
            "POST /trips/{tripId}/hub-check-in",
        }:
            return trip_route(event, route)
        if route in {
            "POST /trips/{tripId}/offers",
            "GET /trips/{tripId}/offers/{offerId}",
            "POST /trips/{tripId}/offers/{offerId}/accept",
            "POST /trips/{tripId}/offers/{offerId}/decline",
        }:
            return offer_route(event, route)
    except ValueError as error:
        return response(400, {"message": str(error)})
    except trips.TripConflict as error:
        return response(409, {"message": str(error)})
    return response(404, {"message": "Route not found"})


def central_stock(table, central_id, payload):
    """Receive a donation or transfer available stock to a delivery hub exactly once."""
    operation = request_id(payload.get("operationId"), "operationId")
    amount = quantity(payload.get("quantity"), "quantity", minimum=1)
    action = payload.get("action")
    destination = payload.get("destinationHubId")
    if action not in {"receive", "transfer"}:
        raise ValueError("action must be receive or transfer")
    if action == "transfer":
        destination = entity_id(destination, "destinationHubId")
        if destination == central_id:
            raise ValueError("Choose a different delivery hub")
    elif destination is not None:
        raise ValueError("A receipt does not take a destinationHubId")
    receipt = {"operationId": operation, "action": action, "quantity": amount,
               "hubId": central_id, "destinationHubId": destination}
    key = {"pk": "CENTRAL#" + central_id, "sk": "STOCK#" + operation}
    def stock_change(hub, change, kind):
        statement = {"TableName": table.name, "Key": trips.hub_key(hub),
                     "UpdateExpression": "ADD #stock :change", "ConditionExpression": "hubType = :kind",
                     "ExpressionAttributeNames": {"#stock": "available"},
                     "ExpressionAttributeValues": {":change": change, ":kind": kind}}
        if change < 0:
            statement["ConditionExpression"] += " AND #stock >= :minimum"
            statement["ExpressionAttributeValues"][":minimum"] = -change
        return {"Update": statement}
    writes = [dispatch.put(table, dict(key, receipt=receipt)),
              stock_change(central_id, amount if action == "receive" else -amount, "central")]
    if destination:
        writes.append(stock_change(destination, amount, "subhub"))
    try:
        trips.transaction(table, writes)
    except trips.TripConflict:
        prior = trips.get_item(table, key)
        if prior and prior["receipt"] == receipt:
            return response(200, receipt)
        raise
    return response(201, receipt)


def handle_authenticated(event, context, table):
    route = event.get("routeKey")
    try:
        browser_auth.principal(event)
        payload = read_body(event) if route in {
            "POST /requests", "POST /requests/{requestId}/dispatch", "POST /trips/{tripId}/offers",
        } else None
        role, entity_id = browser_auth.authorize_route(table, event, route, payload)
        if route == "GET /board":
            snapshot = board.get_board(table, role, entity_id)
            if browser_auth.is_admin(event):
                snapshot["actor"]["admin"] = True
            return response(200, snapshot)
        if route == "POST /demo/reset":
            if read_body(event).get("confirm") is not True:
                raise ValueError("Send confirm: true to reset the demo for everyone")
            return response(200, demo_reset.reset(table))
        if route == "GET /activity":
            return response(200, {"activity": activity.list_events(
                table, role, entity_id, everyone=browser_auth.is_admin(event))})
        if route == "GET /surplus":
            return response(200, {"surplus": list_surplus(table, entity_id),
                                  "urgent": urgent.list_calls(table, entity_id)})
        if route == "POST /central/stock":
            result = central_stock(table, entity_id, read_body(event))
        elif route == "PATCH /volunteers/me/shift":
            result = shift_route(event, entity_id)
        elif route == "POST /volunteers/me/end-rest":
            result = end_rest(table, entity_id)
        elif route == "POST /surplus/{tripId}/claim":
            result = claim_surplus(event, entity_id)
        elif "/stock-asks" in (route or ""):
            result = stock_ask_route(event, route, entity_id)
        elif route == "POST /urgent/{tripId}/help":
            result = help_route(event, entity_id)
        else:
            result = handle_api_route(event, context)
        if route and route.startswith(("POST ", "PATCH ")):
            identifiers = {name: value for name, value in (event.get("pathParameters") or {}).items()
                           if name in {"requestId", "tripId", "offerId"}}
            body = json.loads(result["body"])
            for field in ("requestId", "tripId", "offerId"):
                if isinstance(body.get(field), str):
                    identifiers[field] = body[field]
            activity.record(table, role, entity_id, route, result["statusCode"], identifiers)
        return result
    except browser_auth.AccessDenied as error:
        return response(error.status_code, {"message": error.message})
    except ValueError as error:
        return response(400, {"message": str(error)})
    except trips.TripConflict as error:
        return response(409, {"message": str(error)})


# These only read, so they do not wait for the demo lock. Reading one offer is
# left out because it can also expire that offer.
READ_ONLY = {"GET /board", "GET /activity", "GET /surplus"}


def handler(event, context):
    route = event.get("routeKey")
    scheduled = route is None and event.get("action") == "expireDetourOffers"
    if route == "POST /login":
        try:
            return response(*password_login.sign_in(request_table(), read_body(event)))
        except ValueError as error:
            return response(400, {"message": str(error)})
    try:
        if not scheduled:
            browser_auth.principal(event)
        table = request_table()
        if route in READ_ONLY:
            if trips.get_item(table, demo_reset.PENDING):
                raise trips.TripConflict("Demo is resetting; retry shortly")
            return handle_authenticated(event, context, table)
        with demo_reset.exclusive(table, resetting=route == "POST /demo/reset"):
            if scheduled:
                return handle_api_route(event, context)
            return handle_authenticated(event, context, table)
    except browser_auth.AccessDenied as error:
        return response(error.status_code, {"message": error.message})
    except trips.TripConflict as error:
        if scheduled:
            return {"skipped": True}
        return response(409, {"message": str(error)})
