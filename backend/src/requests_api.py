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
    from . import board, browser_auth, detours, trips
else:
    import board
    import browser_auth
    import detours
    import trips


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
    unknown_fields = payload.keys() - EDITABLE_REQUEST_FIELDS - {"expectedVersion", "confirmBulkReduction"}
    if unknown_fields:
        raise ValueError("Unsupported request edit fields: " + ", ".join(sorted(unknown_fields)))
    if not payload.keys() & EDITABLE_REQUEST_FIELDS:
        raise ValueError("Provide at least one editable request field")
    expected_version = quantity(payload.get("expectedVersion"), "expectedVersion", minimum=1)
    confirmed = payload.get("confirmBulkReduction", False)
    if type(confirmed) is not bool:
        raise ValueError("confirmBulkReduction must be a boolean")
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
    unchanged = all(current.get(key) == value for key, value in submission.items())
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
        if trip["status"] == "reserved":
            if shortage:
                status = "assigned"
            else:
                other_writes = trips.cancel_reservation(table, trip)
        elif trip["status"] == "out_for_delivery" and needed:
            status = "out_for_delivery" if shortage else ("delivered" if delivered else "no_shortage")
    update = trips.versioned_update(
        table, key, "request", current, dict(submission, shortage=shortage, status=status)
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
        if previous["trip"]["status"] != "cancelled":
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
                    "AND (attribute_not_exists(cooldownUntil) OR cooldownUntil <= :now)"
                ),
                "ExpressionAttributeNames": {"#availability": "availability", "#capacity": "capacity"},
                "ExpressionAttributeValues": {
                    ":trip": trip_id, ":busy": "busy", ":free": "available", ":load": load,
                    ":now": int(datetime.now(timezone.utc).timestamp()),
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


def handle_api_route(event, _context):
    route = event.get("routeKey")
    if route is None and event.get("action") == "expireDetourOffers":
        return detours.expire_due(request_table())
    try:
        if route == "POST /requests":
            return create_request(event)
        if route == "GET /requests/{requestId}":
            return get_request(event)
        if route == "PATCH /requests/{requestId}":
            return revise_request(event)
        if route == "POST /requests/{requestId}/dispatch":
            return reserve_request(event)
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


def handler(event, context):
    route = event.get("routeKey")
    if route is None and event.get("action") == "expireDetourOffers":
        return handle_api_route(event, context)

    try:
        browser_auth.principal(event)
        payload = read_body(event) if route in {
            "POST /requests", "POST /requests/{requestId}/dispatch", "POST /trips/{tripId}/offers",
        } else None
        table = request_table()
        role, entity_id = browser_auth.authorize_route(table, event, route, payload)
        if route == "GET /board":
            return response(200, board.get_board(table, role, entity_id))
        return handle_api_route(event, context)
    except browser_auth.AccessDenied as error:
        return response(error.status_code, {"message": error.message})
    except ValueError as error:
        return response(400, {"message": str(error)})
