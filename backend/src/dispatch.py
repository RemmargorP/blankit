"""Rank eligible volunteers and manage time-limited job reservations."""

from datetime import datetime, timedelta, timezone
from uuid import uuid4

from boto3.dynamodb.conditions import Key

if __package__:
    from . import board, trips
else:
    import board
    import trips


JOB_SECONDS = 180
RETRY_SECONDS = 300


def utc(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def travel_minutes(volunteer, hub, shelter):
    def distance(a, b):
        return sum(abs(a["location"][axis] - b["location"][axis]) for axis in ("x", "y"))
    return int((distance(volunteer, hub) + distance(hub, shelter)) * hub.get("travelMinutesPerGridUnit", 2))


def within_window(request, minutes, now):
    arrival = datetime.fromtimestamp(now, timezone.utc) + timedelta(minutes=float(minutes))
    return max(arrival, utc(request["receivingStartsAt"])) <= min(
        utc(request["neededBy"]), utc(request["receivingEndsAt"])
    )


def rank(table, request, now):
    shelter = trips.get_item(table, {"pk": f"SHELTER#{request['shelterId']}", "sk": "METADATA"})
    if not shelter:
        raise trips.TripConflict("Shelter location is missing")
    test_request = board.is_test_record(shelter, request["shelterId"])
    test_run = request["shelterId"].rsplit("-", 1)[-1]
    hubs, volunteers, main = [], [], []
    for item in board.scan_items(table):
        if board.is_test_record(item, item["pk"].partition("#")[2]) != test_request:
            continue
        if test_request and not item["pk"].endswith("-" + test_run):
            continue
        if item["pk"].startswith("HUB#") and item["available"] >= request["shortage"]:
            if shelter.get("serviceHubId", item["hubId"]) == item["hubId"]:
                hubs.append(item)
            elif item.get("hubType") == "central":
                main.append(item)
        if item["pk"].startswith("VOLUNTEER#"):
            volunteers.append(item)

    # A large request can be more than a delivery hub holds. The main hub covers it then.
    hubs = hubs or main
    candidates, skipped = [], []
    attempted = request.get("attemptedVolunteerIds", [])
    for volunteer in volunteers:
        identifier = volunteer["volunteerId"]
        info = {"volunteerId": identifier, "tripsToday": trips.trips_today(volunteer, now)}
        reason = None
        if identifier in attempted:
            reason = "already offered this round"
        elif not volunteer.get("onShift", volunteer.get("availability") != "unavailable"):
            reason = "off shift"
        elif volunteer.get("availability") != "available" or volunteer.get("activeTripId"):
            reason = "busy or unavailable"
        elif volunteer.get("cooldownUntil", 0) > now:
            reason = "cooldown"
        elif volunteer["capacity"] < request["shortage"]:
            reason = "insufficient carrying capacity"
        elif not hubs:
            reason = "no hub has enough stock"
        if reason:
            skipped.append(dict(info, reason=reason, eligible=False))
            continue
        options = [(travel_minutes(volunteer, hub, shelter), hub["hubId"]) for hub in hubs]
        minutes, hub_id = min(options)
        if not within_window(request, minutes, now):
            skipped.append(dict(info, reason="cannot meet receiving deadline", eligible=False))
            continue
        candidates.append(dict(info, hubId=hub_id, travelMinutes=minutes, capacity=volunteer["capacity"], eligible=True))

    if not candidates:
        return [], sorted(skipped, key=lambda item: item["volunteerId"])
    candidates.sort(key=lambda item: (
        item["travelMinutes"], item["tripsToday"], -item["capacity"], item["volunteerId"],
    ))
    for index, item in enumerate(candidates):
        item["rank"] = index + 1
        item["reason"] = "shortest travel time, then fewer trips today, then larger capacity"
    return candidates, sorted(skipped, key=lambda item: item["volunteerId"])


def put(table, item):
    return {"Put": {"TableName": table.name, "Item": item, "ConditionExpression": "attribute_not_exists(pk)"}}


def tied_for_first(candidates):
    """Everyone as close as the first driver, from the same hub, with as many trips today."""
    same = ("hubId", "travelMinutes", "tripsToday")
    return [item for item in candidates if all(item[key] == candidates[0][key] for key in same)]


def offer_job(table, request, group, decisions, now):
    """Offer one job. Drivers who tie are asked together, and the first to accept gets it."""
    trip_id = str(uuid4())
    candidate, asked = group[0], [item["volunteerId"] for item in group]
    hub_id, volunteer_id = candidate["hubId"], candidate["volunteerId"]
    load = request["shortage"]
    trip = {
        "tripId": trip_id, "requestId": request["requestId"], "shelterId": request["shelterId"],
        "hubId": hub_id, "volunteerId": volunteer_id, "reservedQuantity": load,
        "status": "awaiting_acceptance", "jobStatus": "pending", "jobExpiresAt": now + JOB_SECONDS,
        "travelMinutes": candidate["travelMinutes"], "askedVolunteerIds": asked, "version": 1,
    }
    update = trips.versioned_update(table, trips.request_key(request["requestId"]), "request", request, {
        "tripId": trip_id, "hubId": hub_id, "volunteerId": volunteer_id, "status": "awaiting_acceptance",
        "autoDispatch": True, "attemptedVolunteerIds": [*request.get("attemptedVolunteerIds", []), *asked],
        "askedVolunteerIds": asked,
        "dispatchDecisions": decisions, "nextDispatchAt": 0,
    })
    trips.transaction(table, [update, put(table, {**trips.trip_key(trip_id), "trip": trip}),
        put(table, {**trips.dispatch_expiry_key(trip), "tripId": trip_id}),
        {"Update": {
            "TableName": table.name, "Key": trips.hub_key(hub_id),
            "UpdateExpression": "SET #available = #available - :load ADD #reserved :load",
            "ConditionExpression": "#available >= :load",
            "ExpressionAttributeNames": {"#available": "available", "#reserved": "reserved"},
            "ExpressionAttributeValues": {":load": load},
        }},
        *({"Update": {
            "TableName": table.name, "Key": trips.volunteer_key(name),
            "UpdateExpression": "SET activeTripId = :trip, #availability = :busy",
            "ConditionExpression": (
                "#availability = :free AND #capacity >= :load AND attribute_not_exists(activeTripId) "
                "AND (attribute_not_exists(cooldownUntil) OR cooldownUntil <= :now) "
                "AND (attribute_not_exists(onShift) OR onShift = :on)"
            ),
            "ExpressionAttributeNames": {"#availability": "availability", "#capacity": "capacity"},
            "ExpressionAttributeValues": {":trip": trip_id, ":busy": "busy", ":free": "available",
                                          ":load": load, ":now": now, ":on": True},
        }} for name in asked),
    ])
    return trip


def auto_dispatch(table, identifier, *, scheduled=False):
    item = trips.get_item(table, trips.request_key(identifier))
    if not item:
        return 404, {"message": "Shelter request not found"}
    request = item["request"]
    if request.get("tripId") and request["status"] in {"awaiting_acceptance", "assigned", "out_for_delivery"}:
        trip = trips.get_item(table, trips.trip_key(request["tripId"]))["trip"]
        return 200, {"requestId": identifier, "trip": trip, "candidates": request.get("dispatchDecisions", [])}
    if request["status"] != "pending_dispatch" or request["shortage"] <= 0:
        return 409, {"message": "This request has no shortage available to dispatch"}
    now = trips.now_epoch()
    if request.get("nextDispatchAt", 0) > now:
        return 200, {"requestId": identifier, "trip": None, "candidates": request.get("dispatchDecisions", [])}
    candidates, skipped = rank(table, request, now)
    decisions = candidates + skipped
    tied = tied_for_first(candidates) if candidates else []
    # If one of the tied drivers just became busy, go back to asking one at a time.
    for group in [*([tied] if len(tied) > 1 else []), *([item] for item in candidates)]:
        names = {item["volunteerId"] for item in group}
        chosen = [dict(entry, selected=entry["volunteerId"] in names) for entry in decisions]
        try:
            trip = offer_job(table, request, group, chosen, now)
            return 201, {"requestId": identifier, "trip": trip, "candidates": chosen}
        except trips.TripConflict:
            current = trips.get_item(table, trips.request_key(identifier))["request"]
            if current["version"] != request["version"]:
                return auto_dispatch(table, identifier, scheduled=scheduled)
            if len(group) == 1:
                group[0]["reason"] = "reservation changed before assignment"
    # Keep a waiting request opted in. Start a new round after five minutes.
    update = trips.versioned_update(table, trips.request_key(identifier), "request", request, {
        "autoDispatch": True, "attemptedVolunteerIds": [], "dispatchDecisions": decisions,
        "nextDispatchAt": now + RETRY_SECONDS,
    })
    trips.transaction(table, [update])
    return 200, {"requestId": identifier, "trip": None, "candidates": decisions}


def settled(trip, requested, volunteer_id):
    """Answer a driver whose job was already decided, possibly by another driver."""
    if requested and volunteer_id in trip.get("declinedVolunteerIds", []):
        return (200, trip) if requested == "declined" else (409, {"message": "You already declined this job"})
    if trip.get("jobStatus") == "accepted" and volunteer_id not in {None, trip["volunteerId"]}:
        return 409, {"message": "Another driver accepted this job first"}
    return (200, trip) if requested == trip.get("jobStatus") else (409, {"message": "Job already resolved", "trip": trip})


def decide(table, trip_id, decision=None, volunteer_id=None):
    item = trips.get_item(table, trips.trip_key(trip_id))
    if not item:
        return 404, {"message": "Trip not found"}
    trip = item["trip"]
    requested = {"accept": "accepted", "decline": "declined"}.get(decision)
    now = trips.now_epoch()
    if trip.get("jobStatus") != "pending":
        return settled(trip, requested, volunteer_id)
    asked = trips.asked_volunteers(trip)
    me = volunteer_id or trip["volunteerId"]
    if requested and me not in asked:
        return settled(trip, requested, me)
    if now >= trip["jobExpiresAt"]:
        outcome = "expired"
    elif not requested:
        return 200, trip
    else:
        outcome = requested
    request = trips.get_item(table, trips.request_key(trip["requestId"]))["request"]
    if request.get("tripId") != trip_id or request["status"] != "awaiting_acceptance":
        raise trips.TripConflict("The request is no longer awaiting this volunteer")
    if outcome == "accepted" and not within_window(request, trip["travelMinutes"], now):
        outcome = "expired"
    others = [name for name in asked if name != me]
    still_asking = outcome == "declined" and bool(others)
    if outcome == "accepted":
        update = trips.versioned_update(table, trips.trip_key(trip_id), "trip", trip, {
            "status": "reserved", "jobStatus": "accepted", "decidedAt": now, "volunteerId": me,
        })
        writes = [update, {"Delete": {"TableName": table.name, "Key": trips.dispatch_expiry_key(trip)}},
                  *(trips.release_volunteer(table, trip_id, name) for name in others)]
        changes = {"status": "assigned", "volunteerId": me}
    elif still_asking:
        # The offer stays open for the other drivers who were asked with this one.
        update = trips.versioned_update(table, trips.trip_key(trip_id), "trip", trip, {
            "volunteerId": others[0], "declinedVolunteerIds": [*trip.get("declinedVolunteerIds", []), me],
        })
        writes = [update, trips.release_volunteer(table, trip_id, me)]
        changes = {"volunteerId": others[0], "askedVolunteerIds": others}
    else:
        writes = trips.cancel_reservation(table, trip, outcome)
        update = writes[0]
        changes = {"status": "pending_dispatch", "tripId": None, "hubId": None, "volunteerId": None}
    try:
        trips.transaction(table, [*writes, trips.versioned_update(
            table, trips.request_key(trip["requestId"]), "request", request, changes
        )])
    except trips.TripConflict:
        latest = trips.get_item(table, trips.trip_key(trip_id))["trip"]
        if latest.get("jobStatus") != "pending":
            return settled(latest, requested, volunteer_id)
        raise
    result = update["Update"]["ExpressionAttributeValues"][":updated"]
    if outcome != "accepted" and not still_asking:
        try:
            auto_dispatch(table, request["requestId"], scheduled=True)
        except trips.TripConflict:
            pass  # The scheduled sweep retries any still-pending request.
    return (200, result) if outcome == requested or not requested else (409, {"message": "Job already expired", "trip": result})


def expire_and_retry(table):
    now = trips.now_epoch()
    due = table.query(KeyConditionExpression=Key("pk").eq(trips.DISPATCH_EXPIRY) &
                      Key("sk").lt(f"{now + 1:012d}#"), Limit=25, ConsistentRead=True)["Items"]
    expired = []
    for entry in due:
        try:
            _, result = decide(table, entry["tripId"])
            if result.get("jobStatus") == "expired":
                expired.append(result)
        except trips.TripConflict:
            continue
    retried = 0
    waiting = [item["request"] for item in board.scan_items(table) if item.get("request")]
    # Shelters that gave blankets away, then urgent ones, then whoever confirmed first.
    waiting.sort(key=lambda request: (not request.get("priority"), not request.get("urgent"),
                                      request.get("confirmedAt", 0)))
    for request in waiting:
        if not request.get("autoDispatch") or request["status"] != "pending_dispatch":
            continue
        if request.get("nextDispatchAt", 0) > now or not within_window(request, 0, now):
            continue
        try:
            auto_dispatch(table, request["requestId"], scheduled=True)
            retried += 1
        except trips.TripConflict:
            continue
        if retried >= 10:
            break
    return expired, retried
