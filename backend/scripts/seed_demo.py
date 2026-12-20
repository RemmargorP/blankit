"""Load the synthetic hub, shelter, and volunteer records into DynamoDB Local."""

import argparse
import json
from pathlib import Path

import boto3


FIXTURES = Path(__file__).resolve().parents[1] / "demo" / "fixtures.json"


def seed_demo(table, fixture_path=FIXTURES, scenario_seed=None):
    with fixture_path.open(encoding="utf-8") as file:
        fixtures = json.load(file)

    if scenario_seed is not None:
        from demo.delhi import make_demo
        fixtures = make_demo(scenario_seed)
    from datetime import datetime, timezone, timedelta
    now = datetime.now(timezone.utc)
    day = (now + timedelta(hours=5, minutes=30)).date().isoformat()
    records = [
        dict(hub, pk=f"HUB#{hub['hubId']}", sk="STOCK", reserved=0,
             travelMinutesPerGridUnit=fixtures["travelMinutesPerGridUnit"])
        for hub in fixtures["hubs"]
    ]
    records.extend(
        dict(shelter, pk=f"SHELTER#{shelter['shelterId']}", sk="METADATA", timeZone="Asia/Kolkata")
        for shelter in fixtures["shelters"]
    )
    records.extend(
        dict(volunteer, pk=f"VOLUNTEER#{volunteer['volunteerId']}", sk="METADATA", consecutiveTrips=volunteer.get("consecutiveTrips", 0),
             tripsTodayDate=day, cooldownUntil=int(now.timestamp()) + 60 * volunteer["cooldownMinutesLeft"] if volunteer.get("cooldownMinutesLeft") else 0)
        for volunteer in fixtures["volunteers"]
    )
    if fixtures.get("city") == "Delhi":
        marker = {"pk": "NETWORK#delhi", "sk": "METADATA"}
        current = table.get_item(Key=marker, ConsistentRead=True).get("Item")
        if current:
            if current["seed"] != fixtures["scenarioSeed"]:
                raise ValueError("Use a fresh demo table to change scenario seeds")
            return 0
        # Reject mixed catalogs and atomically publish the entire new network.
        if table.scan(Limit=1, ConsistentRead=True)["Items"]:
            raise ValueError("Delhi requires a fresh demo table; existing inventory is preserved")
        writes = [{"Put": {"TableName": table.name, "Item": item, "ConditionExpression": "attribute_not_exists(pk)"}}
                  for item in [*records, dict(marker, seed=fixtures["scenarioSeed"])]]
        table.meta.client.transact_write_items(TransactItems=writes)
        return len(records)
    added = 0
    for record in records:
        try:
            table.put_item(Item=record, ConditionExpression="attribute_not_exists(pk)")
        except table.meta.client.exceptions.ConditionalCheckFailedException:
            continue
        added += 1
    return added


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--table", default="blanket-run-local")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--scenario-seed", type=int)
    args = parser.parse_args()
    dynamodb = boto3.resource(
        "dynamodb",
        endpoint_url=f"http://127.0.0.1:{args.port}",
        region_name="ap-southeast-2",
        aws_access_key_id="local",
        aws_secret_access_key="local",
    )
    try:
        table = dynamodb.create_table(
            TableName=args.table,
            BillingMode="PAY_PER_REQUEST",
            AttributeDefinitions=[
                {"AttributeName": "pk", "AttributeType": "S"},
                {"AttributeName": "sk", "AttributeType": "S"},
            ],
            KeySchema=[
                {"AttributeName": "pk", "KeyType": "HASH"},
                {"AttributeName": "sk", "KeyType": "RANGE"},
            ],
        )
    except dynamodb.meta.client.exceptions.ResourceInUseException:
        table = dynamodb.Table(args.table)
    table.wait_until_exists()
    added = seed_demo(table, scenario_seed=args.scenario_seed)
    print(f"Added {added} demo records to {args.table}.")


if __name__ == "__main__":
    main()
