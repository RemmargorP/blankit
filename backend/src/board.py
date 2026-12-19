"""Provide the front-end's role-scoped snapshot of the demo data."""

from collections import defaultdict
from datetime import datetime, timezone

from boto3.dynamodb.conditions import Attr

if __package__:
    from . import browser_auth, trips as trip_utils
else:
    import browser_auth
    import trips as trip_utils


CATALOG_FIELDS = {
    "hubs": ("hubId", "name", "hubType", "latitudeE6", "longitudeE6", "location", "available", "reserved", "travelMinutesPerGridUnit"),
    "shelters": ("shelterId", "name", "serviceHubId", "latitudeE6", "longitudeE6", "location", "opensAt", "closesAt", "timeZone"),
    "volunteers": (
        "volunteerId", "name", "profile", "latitudeE6", "longitudeE6", "location", "capacity", "availability", "consecutiveTrips",
        "cooldownUntil", "tripsToday", "onShift",
    ),
}


def scan_items(table):
    key, sort_key = Attr("pk"), Attr("sk")
    options = {
        "ConsistentRead": True,
        "FilterExpression": (
            (key.begins_with("HUB#") & sort_key.eq("STOCK"))
            | ((key.begins_with("SHELTER#") | key.begins_with("VOLUNTEER#") | key.begins_with("REQUEST#"))
               & sort_key.eq("METADATA"))
            | (key.begins_with("TRIP#") & (sort_key.eq("METADATA") | sort_key.begins_with("OFFER#")))
        ),
    }
    while True:
        result = table.scan(**options)
        yield from result["Items"]
        if not result.get("LastEvaluatedKey"):
            return
        options["ExclusiveStartKey"] = result["LastEvaluatedKey"]


def fields(record, names):
    return {name: record[name] for name in names if name in record}


def is_test_record(record, identifier=""):
    return bool(
        record.get("isSmokeTest")
        or identifier == "smoke-test"
        or identifier.startswith(("hub-smoke-", "volunteer-smoke-", "shelter-smoke-"))
    )


def map_positions(catalogs, active_trips, requests, offers, now):
    """Interpolate for display only. Actual stock advances on confirmed movements."""
    volunteers = {v["volunteerId"]: v for v in catalogs["volunteers"]}
    places = {row[key]: row for group, key in (("hubs", "hubId"), ("shelters", "shelterId"))
              for row in catalogs[group]}
    accepted = {(o["tripId"], o["offerId"]): o for o in offers if o["status"] == "accepted"}
    for trip in active_trips:
        volunteer = volunteers.get(trip["volunteerId"])
        started = trip.get("legStartedAt", trip.get("decidedAt"))
        if not volunteer or "latitudeE6" not in volunteer or not started:
            continue
        if trip["status"] == "reserved":
            stop = trip["hubId"]
        elif trip["status"] == "out_for_delivery":
            offer = accepted.get((trip["tripId"], trip.get("activeOfferId")))
            if requests[trip["requestId"]]["shortage"] and trip["onBoardQuantity"] > trip.get("detourReservedQuantity", 0):
                stop = trip["shelterId"]
            elif offer:
                stop = offer["shelterId"]
                started = max(started, offer.get("decidedAt", started))
            else:
                stop = trip["hubId"]
        else:
            continue
        destination = places[stop]
        duration = 60 * sum(abs(volunteer["location"][axis] - destination["location"][axis]) for axis in ("x", "y"))
        fraction = max(0, min(1, (now-int(started)) / max(1, int(duration))))
        volunteer["displayPosition"] = {
            field: round(int(volunteer[field]) + fraction * int(destination[field] - volunteer[field]))
            for field in ("latitudeE6", "longitudeE6")
        }


def get_board(table, role, entity_id):
    catalogs = {"hubs": [], "shelters": [], "volunteers": []}
    requests, trips, offers = {}, {}, []
    for item in scan_items(table):
        key, sort_key = item["pk"], item["sk"]
        prefix, _, identifier = key.partition("#")
        if is_test_record(item, identifier):
            continue
        if prefix == "HUB" and sort_key == "STOCK":
            catalogs["hubs"].append(fields(item, CATALOG_FIELDS["hubs"]))
        elif prefix == "SHELTER" and sort_key == "METADATA":
            catalogs["shelters"].append(fields(item, CATALOG_FIELDS["shelters"]))
        elif prefix == "VOLUNTEER" and sort_key == "METADATA":
            names = CATALOG_FIELDS["volunteers"]
            if role == "volunteer" and item.get("volunteerId") == entity_id:
                names = (*names, "activeTripId")
            volunteer = fields(item, names)
            volunteer["tripsToday"] = trip_utils.trips_today(item)
            volunteer["onShift"] = item.get("onShift", item.get("availability") != "unavailable")
            catalogs["volunteers"].append(volunteer)
        elif prefix == "REQUEST" and sort_key == "METADATA" and "request" in item:
            requests[identifier] = item["request"]
        elif prefix == "TRIP" and sort_key == "METADATA" and "trip" in item:
            trips[identifier] = item["trip"]
        elif prefix == "TRIP" and sort_key.startswith("OFFER#") and "offer" in item:
            offers.append(item["offer"])

    hub_ids = {item["hubId"] for item in catalogs["hubs"]}
    shelter_ids = {item["shelterId"] for item in catalogs["shelters"]}
    volunteer_ids = {item["volunteerId"] for item in catalogs["volunteers"]}

    # Live verification creates isolated stock and trips. Exclude those records
    # and the shelter requests linked to them from the interactive demo.
    hidden_requests = {
        identifier for identifier, request in requests.items()
        if is_test_record(request)
        or request.get("shelterId") not in shelter_ids
        or (request.get("hubId") and request["hubId"] not in hub_ids)
        or (request.get("volunteerId") and request["volunteerId"] not in volunteer_ids)
    }
    hidden_trips = {
        identifier for identifier, trip in trips.items()
        if is_test_record(trip)
        or trip.get("hubId") not in hub_ids
        or trip.get("volunteerId") not in volunteer_ids
        or trip.get("shelterId") not in shelter_ids
        or trip.get("requestId") in hidden_requests
    }
    hidden_requests.update(trip["requestId"] for identifier, trip in trips.items() if identifier in hidden_trips)
    hidden_requests.update(
        offer["targetRequestId"] for offer in offers
        if offer.get("tripId") in hidden_trips or offer.get("tripId") not in trips
    )
    demo_requests = {identifier: request for identifier, request in requests.items() if identifier not in hidden_requests}
    demo_trips = {identifier: trip for identifier, trip in trips.items() if identifier not in hidden_trips}
    demo_offers = [
        offer for offer in offers
        if not is_test_record(offer)
        and offer.get("tripId") in demo_trips
        and offer.get("targetRequestId") in demo_requests
    ]

    offers_by_trip = defaultdict(list)
    for offer in demo_offers:
        offers_by_trip[offer["tripId"]].append(offer)

    map_positions(catalogs, demo_trips.values(), demo_requests, demo_offers, trip_utils.now_epoch())
    central = role == "hub" and any(h["hubId"] == entity_id and h.get("hubType") == "central" for h in catalogs["hubs"])
    overview = {}
    if central:
        by_hub = {h["hubId"]: {"available": h["available"], "reserved": h["reserved"], "shortage": 0}
                  for h in catalogs["hubs"]}
        serving = {s["shelterId"]: s.get("serviceHubId") for s in catalogs["shelters"]}
        for request in demo_requests.values():
            hub = serving.get(request["shelterId"])
            if hub in by_hub:
                by_hub[hub]["shortage"] += request["shortage"]
        overview["hubOverview"] = by_hub
    return {
        **overview,
        "serverTime": int(datetime.now(timezone.utc).timestamp() * 1000),
        "actor": {"role": role, "entityId": entity_id},
        "hubs": sorted(catalogs["hubs"], key=lambda item: item["hubId"]),
        "shelters": sorted(catalogs["shelters"], key=lambda item: item["shelterId"]),
        "volunteers": sorted(catalogs["volunteers"], key=lambda item: item["volunteerId"]),
        "requests": sorted([
            request for request in demo_requests.values()
            if central or browser_auth.request_visible(request, role, entity_id, demo_trips.get(request.get("detourTripId")))
        ], key=lambda item: item["requestId"]),
        "trips": sorted([
            trip for trip in demo_trips.values()
            if central or browser_auth.trip_visible(trip, role, entity_id, offers_by_trip[trip["tripId"]])
        ], key=lambda item: item["tripId"]),
        "offers": sorted([
            offer for offer in demo_offers
            if central or browser_auth.offer_visible(offer, demo_trips.get(offer["tripId"]), role, entity_id)
        ], key=lambda item: item["offerId"]),
    }
