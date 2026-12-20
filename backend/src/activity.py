"""Role-scoped audit events for browser actions and automatic timeouts."""

from uuid import uuid4

from boto3.dynamodb.conditions import Key

if __package__:
    from . import browser_auth, trips
else:
    import browser_auth
    import trips


PARTITION = "ACTIVITY"


def record(table, role, entity_id, route, status, identifiers=None):
    now = trips.now_epoch()
    event = {"eventId": str(uuid4()), "at": now, "actor": {"role": role, "entityId": entity_id},
             "action": route, "httpStatus": status, **(identifiers or {})}
    table.put_item(Item={"pk": PARTITION, "sk": f"{now:012d}#{event['eventId']}", "event": event})


def list_events(table, role, entity_id, everyone=False):
    """Recent events this actor was part of, or all of them for the administrator."""
    result = []
    options = {"KeyConditionExpression": Key("pk").eq(PARTITION), "ScanIndexForward": False,
               "Limit": 100, "ConsistentRead": True}
    # Read several short pages so a busy actor cannot hide other actors' own entries.
    for _ in range(5):
        page = table.query(**options)
        for item in page["Items"]:
            event = item["event"]
            if everyone or event["actor"] == {"role": role, "entityId": entity_id}:
                result.append(event)
                continue
            trip_id = event.get("tripId")
            request_id = event.get("requestId")
            if trip_id:
                trip = browser_auth.domain_record(table, trips.trip_key(trip_id), "trip")
                if browser_auth.is_trip_actor(trip, role, entity_id):
                    result.append(event)
                    continue
            if request_id:
                request = browser_auth.domain_record(table, trips.request_key(request_id), "request")
                if request and request.get(browser_auth.ID_FIELDS[role]) == entity_id:
                    result.append(event)
        if len(result) >= 50 or not page.get("LastEvaluatedKey"):
            break
        options["ExclusiveStartKey"] = page["LastEvaluatedKey"]
    return result[:50]
