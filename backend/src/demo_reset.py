"""Reset the complete shared Delhi demo while preserving all login records."""

import json
import time
from contextlib import contextmanager
from pathlib import Path
from uuid import uuid4

from boto3.dynamodb.conditions import Attr
from botocore.exceptions import ClientError

if __package__:
    from . import trips
else:
    import trips

CATALOG = Path(__file__).with_name("demo_catalog.json")
LOCK = {"pk": "DEMO_CONTROL", "sk": "LOCK"}
PENDING = {"pk": "DEMO_CONTROL", "sk": "RESET"}
CLEARED = ("DETOUR_EXPIRY", "DISPATCH_EXPIRY", "TRIP#", "REQUEST#", "CENTRAL#", "ACTIVITY")
ACTORS = ("HUB#", "SHELTER#", "VOLUNTEER#")


@contextmanager
def exclusive(table, resetting=False):
    """Serialize API and scheduler work with reset, including on Lambda retries."""
    owner = str(uuid4())
    deadline = time.monotonic() + 2
    while True:
        now = trips.now_epoch()
        try:
            table.put_item(Item={**LOCK, "owner": owner, "leaseUntil": now + 65},
                           ConditionExpression="attribute_not_exists(pk) OR leaseUntil <= :now",
                           ExpressionAttributeValues={":now": now})
            break
        except ClientError as error:
            if error.response["Error"]["Code"] != "ConditionalCheckFailedException":
                raise
            if time.monotonic() >= deadline:
                raise trips.TripConflict("Demo is busy; refresh and retry")
            time.sleep(0.10)
    try:
        if not resetting and trips.get_item(table, PENDING):
            raise trips.TripConflict("Demo reset is incomplete; retry reset")
        yield
    finally:
        try:
            table.delete_item(Key=LOCK, ConditionExpression="#owner = :owner",
                              ExpressionAttributeNames={"#owner": "owner"},
                              ExpressionAttributeValues={":owner": owner})
        except ClientError as error:
            if error.response["Error"]["Code"] != "ConditionalCheckFailedException":
                raise


def starting_records(fixtures, now):
    rate = fixtures["travelMinutesPerGridUnit"]
    records = [dict(hub, pk=f"HUB#{hub['hubId']}", sk="STOCK", reserved=0,
                    travelMinutesPerGridUnit=rate) for hub in fixtures["hubs"]]
    records.extend(dict(shelter, pk=f"SHELTER#{shelter['shelterId']}", sk="METADATA",
                        timeZone="Asia/Kolkata") for shelter in fixtures["shelters"])
    for volunteer in fixtures["volunteers"]:
        rest = volunteer.get("cooldownMinutesLeft", 0)
        records.append(dict(volunteer, pk=f"VOLUNTEER#{volunteer['volunteerId']}", sk="METADATA",
                            consecutiveTrips=volunteer.get("consecutiveTrips", 0),
                            tripsTodayDate=trips.trip_day(now), cooldownUntil=now + 60 * rest if rest else 0))
    return records


def reset(table):
    fixtures = json.loads(CATALOG.read_text(encoding="utf-8"))
    marker = trips.get_item(table, {"pk": "NETWORK#delhi", "sk": "METADATA"})
    if not marker or marker.get("seed") != fixtures["scenarioSeed"]:
        raise trips.TripConflict("Reset requires the deployed Delhi demo seed")
    table.put_item(Item=PENDING)
    records = starting_records(fixtures, trips.now_epoch())
    baseline = {(r["pk"], r["sk"]) for r in records}
    prefixes = (*CLEARED, *ACTORS)
    condition = Attr("pk").begins_with(prefixes[0])
    for prefix in prefixes[1:]:
        condition |= Attr("pk").begins_with(prefix)
    keys = []
    options = {"ConsistentRead": True, "ProjectionExpression": "pk, sk", "FilterExpression": condition}
    while True:
        page = table.scan(**options)
        for item in page["Items"]:
            if (item["pk"], item["sk"]) not in baseline:
                keys.append(item)
        if not page.get("LastEvaluatedKey"):
            break
        options["ExclusiveStartKey"] = page["LastEvaluatedKey"]
    with table.batch_writer() as batch:
        for key in keys:
            batch.delete_item(Key=key)
    table.meta.client.transact_write_items(
        TransactItems=[{"Put": {"TableName": table.name, "Item": item}} for item in records]
    )
    table.delete_item(Key=PENDING)
    return {"reset": True, "recordsCleared": len(keys), "recordsRestored": len(records)}
