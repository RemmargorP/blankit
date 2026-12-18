"""Load the synthetic hub, shelter, and volunteer records into DynamoDB Local."""

import argparse
import json
from pathlib import Path

import boto3


FIXTURES = Path(__file__).resolve().parents[1] / "demo" / "fixtures.json"


def seed_demo(table):
    with FIXTURES.open(encoding="utf-8") as file:
        fixtures = json.load(file)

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
        dict(volunteer, pk=f"VOLUNTEER#{volunteer['volunteerId']}", sk="METADATA", consecutiveTrips=0)
        for volunteer in fixtures["volunteers"]
    )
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
    added = seed_demo(table)
    print(f"Added {added} demo records to {args.table}.")


if __name__ == "__main__":
    main()
