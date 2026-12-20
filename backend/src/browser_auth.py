"""Authenticate demo codes and enforce actor-level access to API routes."""

import hashlib
import os
import re
from uuid import UUID

import boto3
from boto3.dynamodb.conditions import Key

if __package__:
    from . import trips
else:
    import trips


ID_FIELDS = {"shelter": "shelterId", "hub": "hubId", "volunteer": "volunteerId"}


class AccessDenied(Exception):
    def __init__(self, status_code=403, message="Access denied"):
        super().__init__(message)
        self.status_code = status_code
        self.message = message


def valid_identity(role, entity_id):
    return (
        isinstance(role, str)
        and role in ID_FIELDS
        and isinstance(entity_id, str)
        and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", entity_id) is not None
    )


def bearer_code(headers):
    if not isinstance(headers, dict):
        return None
    values = [value for key, value in headers.items() if isinstance(key, str) and key.lower() == "authorization"]
    if len(values) != 1 or not isinstance(values[0], str) or len(values[0]) > 263:
        return None
    match = re.fullmatch(r"Bearer ([A-Za-z0-9_-]{24,256})", values[0], flags=re.IGNORECASE)
    return match.group(1) if match else None


def handler(event, _context):
    """HTTP API payload v2 authorizer, returning simple responses."""
    code = bearer_code(event.get("headers"))
    if code is None:
        return {"isAuthorized": False}
    digest = hashlib.sha256(code.encode("ascii")).hexdigest()
    table = boto3.resource("dynamodb").Table(os.environ["BLANKET_RUN_TABLE"])
    credential = trips.get_item(table, {"pk": f"LOGIN#{digest}", "sk": "METADATA"})
    if not credential or credential.get("expiresAt", trips.now_epoch() + 1) <= trips.now_epoch():
        return {"isAuthorized": False}
    admin = credential.get("role") == "admin" and credential.get("entityId") == "admin"
    role, entity_id = credential.get("role"), credential.get("entityId")
    if admin:
        headers = event.get("headers", {})
        values = [value for key, value in headers.items() if key.lower() == "x-act-as"]
        if not values:
            role, entity_id = "hub", "hub-a"
        elif len(values) == 1 and isinstance(values[0], str) and values[0].count("/") == 1:
            role, entity_id = values[0].split("/")
        else:
            return {"isAuthorized": False}
    if not valid_identity(role, entity_id):
        return {"isAuthorized": False}
    context = {"role": role, "entityId": entity_id}
    if admin:
        context["admin"] = True
    return {"isAuthorized": True, "context": context}


def is_admin(event):
    return event.get("requestContext", {}).get("authorizer", {}).get("lambda", {}).get("admin") is True


def principal(event):
    try:
        context = event["requestContext"]["authorizer"]["lambda"]
        role, entity_id = context["role"], context["entityId"]
    except (KeyError, TypeError):
        raise AccessDenied(401, "Login required") from None
    if not valid_identity(role, entity_id):
        raise AccessDenied(401, "Login required")
    return role, entity_id


def uuid_argument(value, label):
    if isinstance(value, str):
        try:
            canonical = str(UUID(value))
        except ValueError:
            pass
        else:
            if canonical == value.lower():
                return canonical
    raise ValueError(f"{label} must be a UUID")


def domain_record(table, key, field):
    item = trips.get_item(table, key)
    return item.get(field) if item else None


def is_trip_actor(trip, role, entity_id):
    if not trip:
        return False
    if role == "volunteer" and "volunteerId" in trip:
        # Drivers who tie are asked together, so each of them may see the offer.
        return entity_id in trips.asked_volunteers(trip)
    return trip.get(ID_FIELDS[role]) == entity_id


def request_visible(request, role, entity_id, detour_trip=None):
    if not request:
        return False
    if role == "shelter":
        return request.get("shelterId") == entity_id
    return (
        request.get("status") == "pending_dispatch"
        or request.get(ID_FIELDS[role]) == entity_id
        or (role == "volunteer" and request.get("status") == "awaiting_acceptance"
            and entity_id in request.get("askedVolunteerIds", []))
        or is_trip_actor(detour_trip, role, entity_id)
    )


def offer_visible(offer, trip, role, entity_id):
    return bool(
        offer and trip and (
            is_trip_actor(trip, role, entity_id)
            or (role == "shelter" and offer.get("shelterId") == entity_id)
        )
    )


def trip_visible(trip, role, entity_id, offers=()):
    if is_trip_actor(trip, role, entity_id):
        return True
    return bool(trip and role == "shelter" and any(
        entry.get("shelterId") == entity_id for entry in [*offers, *trip.get("helps", [])]
    ))


def trip_offers(table, trip_id):
    options = {
        "KeyConditionExpression": Key("pk").eq(f"TRIP#{trip_id}") & Key("sk").begins_with("OFFER#"),
        "ConsistentRead": True,
    }
    while True:
        result = table.query(**options)
        for item in result["Items"]:
            if "offer" in item:
                yield item["offer"]
        if not result.get("LastEvaluatedKey"):
            return
        options["ExclusiveStartKey"] = result["LastEvaluatedKey"]


def actor_record_exists(table, role, entity_id):
    key = {"pk": f"{role.upper()}#{entity_id}", "sk": "STOCK" if role == "hub" else "METADATA"}
    return trips.get_item(table, key) is not None


def serves(table, hub_id, shelter_id):
    """The central hub may approve for anyone; a delivery hub only for its own shelters."""
    hub = trips.get_item(table, trips.hub_key(hub_id))
    shelter = trips.get_item(table, {"pk": f"SHELTER#{shelter_id}", "sk": "METADATA"})
    return bool(hub and shelter and (
        hub.get("hubType") == "central" or shelter.get("serviceHubId") == hub_id
    ))


def authorize_route(table, event, route, payload=None):
    role, entity_id = principal(event)
    payload = payload or {}
    arguments = event.get("pathParameters") or {}

    if is_admin(event) and not actor_record_exists(table, role, entity_id):
        raise AccessDenied()
    if route == "POST /demo/reset":
        hub = trips.get_item(table, trips.hub_key(entity_id)) if role == "hub" else None
        if is_admin(event) or (hub and hub.get("hubType") == "central"):
            return role, entity_id
        raise AccessDenied()
    if route == "POST /central/stock":
        hub = trips.get_item(table, trips.hub_key(entity_id)) if role == "hub" else None
        if hub and hub.get("hubType") == "central":
            return role, entity_id
        raise AccessDenied()
    if route == "POST /stock-asks":
        if role == "hub" and actor_record_exists(table, role, entity_id):
            return role, entity_id
        raise AccessDenied()
    if route in {"POST /stock-asks/{askId}/approve", "POST /stock-asks/{askId}/decline"}:
        hub = trips.get_item(table, trips.hub_key(entity_id)) if role == "hub" else None
        if hub and hub.get("hubType") == "central":
            return role, entity_id
        raise AccessDenied()
    if route == "GET /board":
        return role, entity_id
    if route == "GET /activity":
        return role, entity_id
    if route in {"GET /surplus", "POST /surplus/{tripId}/claim", "POST /urgent/{tripId}/help"}:
        if role == "shelter" and actor_record_exists(table, role, entity_id):
            return role, entity_id
        raise AccessDenied()
    if route in {"PATCH /volunteers/me/shift", "POST /volunteers/me/end-rest"}:
        if role == "volunteer" and actor_record_exists(table, role, entity_id):
            return role, entity_id
        raise AccessDenied()
    if route == "POST /requests":
        if role == "shelter" and payload.get("shelterId") == entity_id:
            return role, entity_id
        raise AccessDenied()

    if route in {"GET /requests/{requestId}", "PATCH /requests/{requestId}", "POST /requests/{requestId}/dispatch",
                 "POST /requests/{requestId}/auto-dispatch", "POST /requests/{requestId}/confirm"}:
        identifier = uuid_argument(arguments.get("requestId"), "requestId")
        request = domain_record(table, trips.request_key(identifier), "request")
        if route == "GET /requests/{requestId}":
            detour_id = request.get("detourTripId") if request else None
            detour_trip = domain_record(table, trips.trip_key(detour_id), "trip") if detour_id else None
            if request_visible(request, role, entity_id, detour_trip):
                return role, entity_id
            raise AccessDenied(404, "Shelter request not found")
        if (
            route == "POST /requests/{requestId}/auto-dispatch"
            and request and role == "hub" and serves(table, entity_id, request["shelterId"])
        ):
            return role, entity_id
        if request and role == "shelter" and request.get("shelterId") == entity_id:
            return role, entity_id
        if (
            route == "POST /requests/{requestId}/dispatch"
            and role in {"hub", "volunteer"}
            and payload.get(ID_FIELDS[role]) == entity_id
            and request_visible(request, role, entity_id)
            and actor_record_exists(table, role, entity_id)
        ):
            return role, entity_id
        raise AccessDenied()

    trip_routes = {
        "GET /trips/{tripId}", "POST /trips/{tripId}/pickup",
        "POST /trips/{tripId}/dropoffs", "POST /trips/{tripId}/hub-check-in",
        "POST /trips/{tripId}/offers", "GET /trips/{tripId}/offers/{offerId}",
        "POST /trips/{tripId}/offers/{offerId}/accept", "POST /trips/{tripId}/offers/{offerId}/decline",
        "POST /trips/{tripId}/accept", "POST /trips/{tripId}/decline", "POST /trips/{tripId}/collect",
        "POST /trips/{tripId}/advance",
    }
    if route not in trip_routes:
        raise AccessDenied()
    trip_id = uuid_argument(arguments.get("tripId"), "tripId")
    trip = domain_record(table, trips.trip_key(trip_id), "trip")
    assigned = is_trip_actor(trip, role, entity_id)
    if route == "GET /trips/{tripId}":
        offers = trip_offers(table, trip_id) if trip and role == "shelter" and not assigned else ()
        if trip_visible(trip, role, entity_id, offers):
            return role, entity_id
        raise AccessDenied(404, "Trip not found")
    if route == "POST /trips/{tripId}/offers":
        target_id = uuid_argument(payload.get("targetRequestId"), "targetRequestId")
        target = domain_record(table, trips.request_key(target_id), "request")
        if trip and target and role == "shelter" and target.get("shelterId") == entity_id:
            return role, entity_id
        raise AccessDenied()
    if route == "GET /trips/{tripId}/offers/{offerId}":
        offer_id = uuid_argument(arguments.get("offerId"), "offerId")
        offer = domain_record(table, trips.offer_key(trip_id, offer_id), "offer")
        if offer_visible(offer, trip, role, entity_id):
            return role, entity_id
        raise AccessDenied(404, "Detour offer not found")

    if (
        route in {"POST /trips/{tripId}/accept", "POST /trips/{tripId}/decline"}
        and trip and role == "volunteer" and entity_id in trip.get("askedVolunteerIds", [])
    ):
        return role, entity_id  # A driver who answers second is told the job is gone.
    if route == "POST /trips/{tripId}/pickup" and assigned and role in {"hub", "volunteer"}:
        return role, entity_id
    if route == "POST /trips/{tripId}/hub-check-in" and assigned and role == "hub":
        return role, entity_id
    if assigned and role == "volunteer" and route in {
        "POST /trips/{tripId}/dropoffs", "POST /trips/{tripId}/collect", "POST /trips/{tripId}/advance",
        "POST /trips/{tripId}/offers/{offerId}/accept",
        "POST /trips/{tripId}/offers/{offerId}/decline",
        "POST /trips/{tripId}/accept", "POST /trips/{tripId}/decline",
    }:
        return role, entity_id
    raise AccessDenied()
