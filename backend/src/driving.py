"""Simulated driving. There is no GPS: a position is the share of the current leg already travelled."""

if __package__:
    from . import trips
else:
    import trips


def leg(trip, request, accepted_offer, volunteer):
    """Where this trip is heading and when it set off, or None if it is not moving."""
    started = trip.get("legStartedAt", trip.get("decidedAt"))
    if not started:
        return None
    if trip["status"] == "reserved":
        return ("hub", trip["hubId"]), started
    if trip["status"] != "out_for_delivery":
        return None
    coming = [item for item in trip.get("helps", []) if item["status"] == "to_collect"]
    if coming and trip["onBoardQuantity"] + sum(item["quantity"] for item in coming) <= volunteer["capacity"]:
        return ("shelter", coming[0]["shelterId"]), started
    if request["shortage"] and trip["onBoardQuantity"] > trip.get("detourReservedQuantity", 0):
        return ("shelter", trip["shelterId"]), started
    if coming:
        return ("shelter", coming[0]["shelterId"]), started
    if accepted_offer:
        return ("shelter", accepted_offer["shelterId"]), max(started, accepted_offer.get("decidedAt", started))
    return ("hub", trip["hubId"]), started


def seconds(start, end, rate=1):
    return int(60 * rate * sum(abs(start[axis] - end[axis]) for axis in ("x", "y")))


def travelled(trip, started, now):
    return now - int(started) + int(trip.get("legShift", 0))


def advance(table, trip_id):
    """Skip ahead: first to halfway, then to the stop."""
    trip = trips.get_item(table, trips.trip_key(trip_id))["trip"]
    request = trips.get_item(table, trips.request_key(trip["requestId"]))["request"]
    volunteer = trips.get_item(table, trips.volunteer_key(trip["volunteerId"]))
    offer = None
    if trip.get("activeOfferId"):
        offer = trips.get_item(table, trips.offer_key(trip_id, trip["activeOfferId"]))["offer"]
        offer = offer if offer["status"] == "accepted" else None
    heading = leg(trip, request, offer, volunteer)
    if not heading:
        raise trips.TripConflict("This trip is not moving")
    (kind, stop_id), started = heading
    stop = trips.get_item(table, trips.hub_key(stop_id) if kind == "hub" else
                          {"pk": f"SHELTER#{stop_id}", "sk": "METADATA"})
    hub = trips.get_item(table, trips.hub_key(trip["hubId"]))
    total = seconds(volunteer["location"], stop["location"], hub.get("travelMinutesPerGridUnit", 2))
    done = travelled(trip, started, trips.now_epoch())
    if done >= total:
        return 200, trip
    target = -(-total // 2) if done * 2 < total else total
    update = trips.versioned_update(table, trips.trip_key(trip_id), "trip", trip, {
        "legShift": int(trip.get("legShift", 0)) + target - done,
    })
    trips.transaction(table, [update])
    return 200, update["Update"]["ExpressionAttributeValues"][":updated"]
