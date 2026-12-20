"""Manage manually requested detours and their expiry."""

from datetime import datetime, timedelta, timezone

from boto3.dynamodb.conditions import Key

if __package__:
    from . import activity, trips
else:
    import trips
    import activity


EXPIRY_PARTITION = "DETOUR_EXPIRY"


def now_epoch():
    return int(datetime.now(timezone.utc).timestamp())


def expiry_key(offer):
    return {
        "pk": EXPIRY_PARTITION,
        "sk": f"{int(offer['expiresAt']):012d}#{offer['tripId']}#{offer['offerId']}",
    }


def put(table, item):
    return {"Put": {"TableName": table.name, "Item": item, "ConditionExpression": "attribute_not_exists(pk)"}}


def primary_request(table, trip):
    return trips.get_item(table, trips.request_key(trip["requestId"]))["request"]


def added_minutes(table, trip, primary, target, position):
    hub = trips.get_item(table, trips.hub_key(trip["hubId"]))
    shelter = trips.get_item(table, {"pk": f"SHELTER#{target['shelterId']}", "sk": "METADATA"})
    if primary["shortage"]:
        position = trips.get_item(table, {"pk": f"SHELTER#{trip['shelterId']}", "sk": "METADATA"})
        position = position["location"] if position else None
    if not hub or not shelter or position is None:
        raise trips.TripConflict("The hub and shelters need demo locations for a detour")

    def units(start, end):
        return abs(start["x"] - end["x"]) + abs(start["y"] - end["y"])

    finish = hub["location"]
    stop = shelter["location"]
    return hub.get("travelMinutesPerGridUnit", 2) * (
        units(position, stop) + units(stop, finish) - units(position, finish)
    )


def verify_offer(table, trip, primary, target, submission):
    if target["shelterId"] == trip["shelterId"]:
        raise trips.TripConflict("Choose a different shelter for the detour")
    if submission["quantity"] > min(trip["onBoardQuantity"] - primary["shortage"], target["shortage"]):
        raise trips.TripConflict("The quantity exceeds the available surplus or the target shortage")
    extra = added_minutes(table, trip, primary, target, submission["position"])
    if extra > 5:
        raise trips.TripConflict("The detour adds more than five minutes")
    hub = trips.get_item(table, trips.hub_key(trip["hubId"]))
    shelter = trips.get_item(table, {"pk": f"SHELTER#{target['shelterId']}", "sk": "METADATA"})
    position = submission["position"]
    travel = 0
    if primary["shortage"]:
        stop = trips.get_item(table, {"pk": f"SHELTER#{primary['shelterId']}", "sk": "METADATA"})["location"]
        travel += sum(abs(position[axis] - stop[axis]) for axis in ("x", "y"))
        position = stop
    travel += sum(abs(position[axis] - shelter["location"][axis]) for axis in ("x", "y"))
    arrival = datetime.now(timezone.utc) + timedelta(minutes=float(travel * hub.get("travelMinutesPerGridUnit", 2)))
    deadline = min(datetime.fromisoformat(target[field]) for field in ("neededBy", "receivingEndsAt"))
    if arrival > deadline:
        raise trips.TripConflict("The detour cannot meet the target shelter deadline")
    return extra


def replay_offer(existing, submission):
    if existing["submission"] != submission:
        return 409, {"message": "offerId is already in use for this trip"}
    return 200, existing["offer"]


def create_offer(table, trip_id, offer_id, submission, new_target=None):
    key = trips.offer_key(trip_id, offer_id)
    existing = trips.get_item(table, key)
    if existing:
        return replay_offer(existing, submission)
    trip_item = trips.get_item(table, trips.trip_key(trip_id))
    target_key = trips.request_key(submission["targetRequestId"])
    target_item = trips.get_item(table, target_key)
    if trip_item is None or (target_item is None and new_target is None):
        return 404, {"message": "Trip or target request not found"}
    if new_target is not None and target_item is not None:
        raise trips.TripConflict("Claim requestId is already in use")
    target_item = new_target if new_target is not None else target_item
    trip, target = trip_item["trip"], target_item["request"]
    if trip["status"] != "out_for_delivery" or trip.get("activeOfferId"):
        raise trips.TripConflict("The trip must be on the road with no active detour")
    if target["status"] not in {"pending_dispatch", "detour_unassigned"} or target.get("activeOfferId"):
        raise trips.TripConflict("The target request is not available for a detour")

    primary = primary_request(table, trip)
    extra = verify_offer(table, trip, primary, target, submission)
    offer = {
        **submission, "offerId": offer_id, "tripId": trip_id, "shelterId": target["shelterId"],
        "status": "pending", "addedMinutes": extra, "expiresAt": now_epoch() + 180,
        "remainingQuantity": submission["quantity"], "version": 1,
    }
    changes = {"status": "awaiting_volunteer", "activeOfferId": offer_id, "detourTripId": trip_id}
    if new_target is not None:
        target_write = put(table, dict(new_target, request=dict(target, **changes)))
    else:
        target_write = trips.versioned_update(table, target_key, "request", target, changes)
    try:
        trips.transaction(table, [
            put(table, {**key, "submission": submission, "offer": offer}),
            put(table, {**expiry_key(offer), "tripId": trip_id, "offerId": offer_id}),
            trips.versioned_update(table, trips.trip_key(trip_id), "trip", trip, {"activeOfferId": offer_id}),
            target_write,
            {"ConditionCheck": trips.version_check(table, trips.request_key(trip["requestId"]), "request", primary)},
        ])
    except trips.TripConflict:
        existing = trips.get_item(table, key)
        if existing:
            return replay_offer(existing, submission)
        raise
    return 201, offer


def settle_offer(table, offer, status, now):
    trip_id, offer_id = offer["tripId"], offer["offerId"]
    trip_key = trips.trip_key(trip_id)
    target_key = trips.request_key(offer["targetRequestId"])
    trip = trips.get_item(table, trip_key)["trip"]
    target = trips.get_item(table, target_key)["request"]
    if trip.get("activeOfferId") != offer_id or target.get("activeOfferId") != offer_id:
        raise trips.TripConflict("The detour is no longer active")

    offer_changes = {"status": status, "decidedAt": now}
    extra_checks = []
    if status == "accepted":
        primary = primary_request(table, trip)
        offer_changes["addedMinutes"] = verify_offer(table, trip, primary, target, offer)
        trip_changes = {"detourReservedQuantity": offer["quantity"], "legShift": 0}
        request_changes = {"status": "detour_assigned"}
        extra_checks = [
            {"ConditionCheck": trips.version_check(
                table, trips.request_key(trip["requestId"]), "request", primary
            )}
        ]
    else:
        trip_changes = {"activeOfferId": None}
        request_changes = {
            "activeOfferId": None, "detourTripId": None,
            "status": "pending_dispatch" if offer["requeueOnFailure"] else "detour_unassigned",
        }

    update = trips.versioned_update(
        table, trips.offer_key(trip_id, offer_id), "offer", offer, offer_changes
    )
    clause = "<=" if status == "expired" else ">"
    update["Update"]["ConditionExpression"] += f" AND #record.#expiry {clause} :now"
    update["Update"]["ExpressionAttributeNames"]["#expiry"] = "expiresAt"
    values = update["Update"]["ExpressionAttributeValues"]
    values[":now"] = now
    trips.transaction(table, [
        update,
        trips.versioned_update(table, trip_key, "trip", trip, trip_changes),
        trips.versioned_update(table, target_key, "request", target, request_changes),
        {"Delete": {"TableName": table.name, "Key": expiry_key(offer)}},
        *extra_checks,
    ])
    return values[":updated"]


def resolve_offer(table, trip_id, offer_id, decision=None):
    key = trips.offer_key(trip_id, offer_id)
    item = trips.get_item(table, key)
    if not item:
        return 404, {"message": "Detour offer not found"}
    offer = item["offer"]
    now = now_epoch()
    requested_status = {"accept": "accepted", "decline": "declined"}.get(decision)
    status = "expired" if now >= offer["expiresAt"] else requested_status
    if offer["status"] == "pending" and status:
        try:
            offer = settle_offer(table, offer, status, now)
        except trips.TripConflict:
            offer = trips.get_item(table, key)["offer"]
            if offer["status"] == "pending":
                raise
    if not decision or offer["status"] == requested_status or (
        requested_status == "accepted" and offer["status"] == "completed"
    ):
        return 200, offer
    return 409, {"message": "The offer has already been resolved", "offer": offer}


def expire_due(table):
    due = table.query(
        KeyConditionExpression=Key("pk").eq(EXPIRY_PARTITION) & Key("sk").lt(f"{now_epoch() + 1:012d}#"),
        Limit=25,
        ConsistentRead=True,
    )["Items"]
    expired = 0
    for entry in due:
        try:
            _, result = resolve_offer(table, entry["tripId"], entry["offerId"])
        except trips.TripConflict:
            continue
        if result.get("status") == "expired":
            expired += 1
            activity.record(table, "system", "scheduler", "detour expired", 200,
                            {"tripId": result["tripId"], "offerId": result["offerId"],
                             "requestId": result["targetRequestId"]})
    return {"expired": expired}
