"""Seed and verify the deployed Blanket Run Sydney dev stack."""
import argparse
import json
import time
from datetime import datetime, timedelta, timezone
from urllib.parse import urlparse
from uuid import uuid4

import boto3
from botocore.auth import SigV4Auth
from botocore.awsrequest import AWSRequest
from botocore.httpsession import URLLib3Session


REGION = "ap-southeast-2"
STACK = "blanket-run-dev"


def expect_fields(actual, **expected):
    for field, value in expected.items():
        if actual.get(field) != value:
            raise SystemExit(f"FAIL {field}: expected {value!r}, got {actual.get(field)!r}")


def signed_http(credentials, endpoint):
    http = URLLib3Session(timeout=15)

    def call(label, method, path, expected, payload=None):
        data = None if payload is None else json.dumps(payload).encode("utf-8")
        request = AWSRequest(method=method, url=endpoint + path, data=data,
                             headers={"Content-Type": "application/json"})
        SigV4Auth(credentials.get_frozen_credentials(), "execute-api", REGION).add_auth(request)
        reply = http.send(request.prepare())
        if reply.status_code != expected:
            raise SystemExit(f"FAIL {label}: expected HTTP {expected}, got {reply.status_code}")
        print(f"PASS {label} (HTTP {expected})", flush=True)
        return json.loads(reply.content)

    return call


def new_request(shelter, quantity):
    now = datetime.now(timezone.utc)
    start = now - timedelta(minutes=5)
    end = now + timedelta(hours=4)
    return {
        "requestId": str(uuid4()), "shelterId": shelter, "blanketsNeeded": quantity,
        "blanketsOnHand": 0, "neededBy": end.isoformat(), "receivingStartsAt": start.isoformat(),
        "receivingEndsAt": end.isoformat(),
    }


def isolate_stock(table):
    run = uuid4().hex[:12]
    hub, volunteer = f"hub-smoke-{run}", f"volunteer-smoke-{run}"
    common = {"location": {"x": 9, "y": 4}, "isSmokeTest": True}
    table.put_item(
        Item=dict(common, pk=f"HUB#{hub}", sk="STOCK", hubId=hub, available=45, reserved=0),
        ConditionExpression="attribute_not_exists(pk)",
    )
    table.put_item(
        Item=dict(common, pk=f"VOLUNTEER#{volunteer}", sk="METADATA", volunteerId=volunteer,
                  availability="available", capacity=30, consecutiveTrips=0),
        ConditionExpression="attribute_not_exists(pk)",
    )
    return hub, volunteer


def offer_scenario(call, table, expiry):
    hub, volunteer = isolate_stock(table)
    source, target = new_request("shelter-a", 30), new_request("shelter-b", 15)
    source_path, target_path = f"/requests/{source['requestId']}", f"/requests/{target['requestId']}"
    call("source intake", "POST", "/requests", 201, source)
    call("target intake", "POST", "/requests", 201, target)
    assigned = call("manual reservation", "POST", source_path + "/dispatch", 201,
                    {"hubId": hub, "volunteerId": volunteer})
    expect_fields(assigned, reservedQuantity=30)
    call("safe reservation retry", "POST", source_path + "/dispatch", 200,
         {"hubId": hub, "volunteerId": volunteer})
    trip_path = f"/trips/{assigned['tripId']}"

    def movement(route, quantity, offer_id=None):
        payload = {"operationId": str(uuid4()), "quantity": quantity}
        if offer_id:
            payload["offerId"] = offer_id
        return call(route, "POST", trip_path + "/" + route, 200, payload)

    expect_fields(movement("pickup", 30), onBoardQuantity=30)
    latest = call("read assigned request", "GET", source_path, 200)
    revised = call("revise 30 to 5", "PATCH", source_path, 200,
                   {"blanketsNeeded": 5, "expectedVersion": latest["version"]})
    expect_fields(revised, shortage=5)
    offer_id = str(uuid4())
    offer_path = f"{trip_path}/offers/{offer_id}"
    offer = call("create detour offer", "POST", trip_path + "/offers", 201, {
        "offerId": offer_id, "targetRequestId": target["requestId"], "quantity": 15,
        "position": {"x": 3, "y": 2}, "requeueOnFailure": True,
    })
    expect_fields(offer, status="pending", quantity=15)
    if expiry:
        return offer, movement, source_path, target_path, offer_path, hub

    call("accept detour", "POST", offer_path + "/accept", 200)
    first = movement("dropoffs", 5)
    expect_fields(first, deliveredQuantity=5, onBoardQuantity=25)
    second = movement("dropoffs", 15, offer_id)
    expect_fields(second, deliveredQuantity=20, onBoardQuantity=10)
    expect_fields(movement("hub-check-in", 10), returnedQuantity=10, status="completed")
    expect_fields(call("target delivered", "GET", target_path, 200), shortage=0, status="delivered")
    verify_hub(table, hub, 25)


def verify_hub(table, hub, available):
    result = table.get_item(Key={"pk": f"HUB#{hub}", "sk": "STOCK"}, ConsistentRead=True)["Item"]
    expect_fields(result, available=available, reserved=0)
    print(f"PASS isolated hub balance (available {available}, reserved 0)", flush=True)


def verify_expiry(call, table, state):
    offer, movement, _, target_path, offer_path, hub = state
    key = {"pk": f"TRIP#{offer['tripId']}", "sk": f"OFFER#{offer['offerId']}"}
    print("Waiting for EventBridge to expire the pending offer without a browser request.", flush=True)
    deadline = offer["expiresAt"] + 120
    while True:
        current = table.get_item(Key=key, ConsistentRead=True)["Item"]["offer"]
        if current["status"] == "expired":
            break
        if time.time() >= deadline:
            raise SystemExit("FAIL scheduled expiry: DynamoDB still shows a pending offer")
        time.sleep(min(12, max(1, deadline - time.time())))
    print("PASS scheduled expiry observed directly in DynamoDB", flush=True)
    late = call("reject late acceptance", "POST", offer_path + "/accept", 409)
    expect_fields(late["offer"], status="expired")
    expect_fields(call("target requeued once", "GET", target_path, 200), status="pending_dispatch",
                  shortage=15, version=3)
    expect_fields(movement("dropoffs", 5), deliveredQuantity=5)
    expect_fields(movement("hub-check-in", 25), returnedQuantity=25, status="completed")
    verify_hub(table, hub, 40)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--account", required=True, help="Expected AWS development account ID")
    parser.add_argument("--profile")
    args = parser.parse_args()
    from scripts.seed_demo import seed_demo

    session = boto3.Session(profile_name=args.profile, region_name=REGION)
    if session.client("sts").get_caller_identity()["Account"] != args.account:
        raise SystemExit("Connected AWS account is not the intended Sydney development account")
    stack = session.client("cloudformation").describe_stacks(StackName=STACK)["Stacks"][0]
    outputs = {output["OutputKey"]: output["OutputValue"] for output in stack["Outputs"]}
    endpoint = outputs.get("ApiUrl", "")
    if stack["StackStatus"] != "UPDATE_COMPLETE" or not endpoint.startswith("https://") or not (
        urlparse(endpoint).hostname or ""
    ).endswith(".execute-api.ap-southeast-2.amazonaws.com"):
        raise SystemExit("Could not verify the updated Sydney development stack and API output")
    table = session.resource("dynamodb").Table(outputs["TableName"])
    added = seed_demo(table)
    print(f"Demo fixture records inserted: {added}. Existing records were preserved.", flush=True)
    call = signed_http(session.get_credentials(), endpoint)
    pending = offer_scenario(call, table, expiry=True)
    offer_scenario(call, table, expiry=False)
    verify_expiry(call, table, pending)
    print("PASS signed Sydney backend and scheduled expiry", flush=True)


if __name__ == "__main__":
    main()
