"""Seed and verify the deployed Blanket Run Sydney development stack.

Only synthetic smoke-test actors and requests are used for stock movement checks.
Supply the same private --codes-file used to provision the 22 Delhi demo logins.
"""

import argparse
import secrets
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4

import boto3
from botocore.httpsession import URLLib3Session

if __package__:
    from .demo_login import (
        REGION, create_or_load_codes, demo_identities, development_stack,
        provision_code, provision_demo_logins,
    )
    from .seed_demo import seed_demo
    from .smoke_api import api_endpoint, call_api, send_request
else:
    from demo_login import (
        REGION, create_or_load_codes, demo_identities, development_stack,
        provision_code, provision_demo_logins,
    )
    from seed_demo import seed_demo
    from smoke_api import api_endpoint, call_api, send_request


def expect_fields(actual, **expected):
    for field, value in expected.items():
        if actual.get(field) != value:
            raise SystemExit(f"FAIL {field}: expected {value!r}, got {actual.get(field)!r}")


def bearer_http(endpoint):
    http = URLLib3Session(timeout=15)

    def call(label, method, path, expected, payload=None, *, code=None):
        result = call_api(http, code, method, endpoint + path, expected, payload)
        print(f"PASS {label} (HTTP {expected})", flush=True)
        return result

    return call


def verify_board_and_cors(endpoint, codes, origins):
    http = URLLib3Session(timeout=15)
    call_api(http, None, "GET", endpoint + "/board", (401, 403))
    call_api(http, "invalid-demo-code", "GET", endpoint + "/board", (401, 403))
    identities = demo_identities()
    required = {"serverTime", "hubs", "shelters", "volunteers", "requests", "trips", "offers"}
    for role in ("hub", "shelter", "volunteer"):
        code = codes[role][sorted(codes[role])[0]]
        result = call_api(http, code, "GET", endpoint + "/board", 200)
        if not required.issubset(result) or type(result["serverTime"]) is not int:
            raise SystemExit("FAIL board response fields or serverTime")
        if abs(result["serverTime"] - int(time.time() * 1000)) > 300_000:
            raise SystemExit("FAIL board serverTime is not a current Unix timestamp in milliseconds")
        for key in required - {"serverTime"}:
            if not isinstance(result[key], list):
                raise SystemExit(f"FAIL board {key} is not an array")
            for entry in result[key]:
                if {"pk", "sk", "loginDigest", "isSmokeTest"} & set(entry):
                    raise SystemExit(f"FAIL board {key} exposes private database fields")
        for catalog_role, catalog_id_field in (
            ("hub", "hubId"), ("shelter", "shelterId"), ("volunteer", "volunteerId")
        ):
            catalog_ids = {entry[catalog_id_field] for entry in result[catalog_role + "s"]}
            if catalog_ids != identities[catalog_role]:
                raise SystemExit(f"FAIL {role} board has unexpected or missing demo {catalog_role} records")
            if any("-smoke-" in entity_id for entity_id in catalog_ids):
                raise SystemExit("FAIL board exposes synthetic smoke-test actors")
        print(f"PASS {role} bearer login and board", flush=True)
    for origin in origins:
        reply = send_request(http, None, "OPTIONS", endpoint + "/board", headers={
            "Origin": origin, "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": "authorization,content-type",
        })
        allowed_headers = {header.strip().lower() for header in
                           reply.headers.get("Access-Control-Allow-Headers", "").split(",")}
        allowed_methods = {method.strip().upper() for method in
                           reply.headers.get("Access-Control-Allow-Methods", "").split(",")}
        if (
            reply.status_code not in {200, 204}
            or reply.headers.get("Access-Control-Allow-Origin") != origin
            or not {"authorization", "content-type"}.issubset(allowed_headers)
            or not {"GET", "POST", "PATCH"}.issubset(allowed_methods)
        ):
            raise SystemExit(f"FAIL CORS preflight for {origin}")
        authorized_reply = send_request(http, codes["shelter"]["shelter-a"], "GET", endpoint + "/board",
                                        headers={"Origin": origin})
        if authorized_reply.status_code != 200 or authorized_reply.headers.get("Access-Control-Allow-Origin") != origin:
            raise SystemExit(f"FAIL browser board response for {origin}")
        print(f"PASS browser CORS for {origin}", flush=True)
    rejected = send_request(http, None, "OPTIONS", endpoint + "/board", headers={
        "Origin": "https://unapproved-origin.example", "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": "authorization",
    })
    if rejected.headers.get("Access-Control-Allow-Origin") in {"*", "https://unapproved-origin.example"}:
        raise SystemExit("FAIL CORS allows an unapproved origin")
    print("PASS missing/invalid credentials rejected and unapproved origin denied", flush=True)


def new_request(shelter, quantity, *, now=None):
    now = now or datetime.now(timezone.utc)
    return {
        "requestId": str(uuid4()), "shelterId": shelter, "blanketsNeeded": quantity,
        "blanketsOnHand": 0, "neededBy": (now + timedelta(hours=4)).isoformat(),
        "receivingStartsAt": (now - timedelta(minutes=5)).isoformat(),
        "receivingEndsAt": (now + timedelta(hours=4)).isoformat(),
        "incomingDeliveries": [],
    }


def isolate_actors(table):
    run = uuid4().hex[:12]
    hub, volunteer = f"hub-smoke-{run}", f"volunteer-smoke-{run}"
    source, target = f"shelter-smoke-source-{run}", f"shelter-smoke-target-{run}"
    common = {"location": {"x": 9, "y": 4}, "isSmokeTest": True}
    records = [
        ("hub", hub, dict(common, pk=f"HUB#{hub}", sk="STOCK", hubId=hub,
                          available=45, reserved=0, travelMinutesPerGridUnit=2)),
        ("volunteer", volunteer, dict(common, pk=f"VOLUNTEER#{volunteer}", sk="METADATA",
                                      volunteerId=volunteer, availability="available",
                                      capacity=30, consecutiveTrips=0)),
    ]
    for shelter_id, location in ((source, {"x": 3, "y": 2}), (target, {"x": 5, "y": 2})):
        records.append(("shelter", shelter_id, {
            "pk": f"SHELTER#{shelter_id}", "sk": "METADATA", "shelterId": shelter_id,
            "location": location, "opensAt": "00:00", "closesAt": "23:59",
            "timeZone": "Asia/Kolkata", "isSmokeTest": True,
        }))
    logins = {}
    for role, entity_id, record in records:
        table.put_item(Item=record, ConditionExpression="attribute_not_exists(pk)")
        code = secrets.token_urlsafe(32)
        provision_code(table, role, entity_id, code)
        logins[entity_id] = code
    return {
        "hub": hub, "volunteer": volunteer, "source": source, "target": target,
        "hub_code": logins[hub], "volunteer_code": logins[volunteer],
        "source_code": logins[source], "target_code": logins[target],
    }


def movement(call, actors, trip_path, route, quantity, offer_id=None):
    payload = {"operationId": str(uuid4()), "quantity": quantity}
    if offer_id:
        payload["offerId"] = offer_id
    code = actors["hub_code"] if route in {"pickup", "hub-check-in"} else actors["volunteer_code"]
    return call(route, "POST", trip_path + "/" + route, 200, payload, code=code)


def dispatch_trip(call, actors, request_path):
    assignment = {"hubId": actors["hub"], "volunteerId": actors["volunteer"]}
    trip = call("manual reservation", "POST", request_path + "/dispatch", 201,
                assignment, code=actors["source_code"])
    retry = call("safe reservation retry", "POST", request_path + "/dispatch", 200,
                 assignment, code=actors["source_code"])
    expect_fields(retry, tripId=trip["tripId"])
    return trip


def offer_scenario(call, table, demo_codes, expiry):
    actors = isolate_actors(table)
    source = new_request(actors["source"], 30)
    target = new_request(actors["target"], 15)
    source_path = f"/requests/{source['requestId']}"
    target_path = f"/requests/{target['requestId']}"
    call("source intake", "POST", "/requests", 201, source, code=actors["source_code"])
    call("target intake", "POST", "/requests", 201, target, code=actors["target_code"])
    call("wrong shelter cannot read private request", "GET", source_path, 404,
         code=actors["target_code"])
    trip = dispatch_trip(call, actors, source_path)
    expect_fields(trip, reservedQuantity=30)
    trip_path = f"/trips/{trip['tripId']}"

    call("wrong hub cannot pick up", "POST", trip_path + "/pickup", 403,
         {"operationId": str(uuid4()), "quantity": 30}, code=demo_codes["hub"]["hub-a"])
    expect_fields(movement(call, actors, trip_path, "pickup", 30), onBoardQuantity=30)
    latest = call("read assigned request", "GET", source_path, 200, code=actors["source_code"])
    revised = call("revise 30 to 5", "PATCH", source_path, 200,
                   {"blanketsNeeded": 5, "expectedVersion": latest["version"]},
                   code=actors["source_code"])
    expect_fields(revised, shortage=5)
    offer_id = str(uuid4())
    offer_path = f"{trip_path}/offers/{offer_id}"
    offer = call("create detour offer", "POST", trip_path + "/offers", 201, {
        "offerId": offer_id, "targetRequestId": target["requestId"], "quantity": 15,
        "position": {"x": 3, "y": 2}, "requeueOnFailure": True,
    }, code=actors["target_code"])
    expect_fields(offer, status="pending", quantity=15)
    call("wrong volunteer cannot accept the offer", "POST", offer_path + "/accept", 403,
         code=demo_codes["volunteer"]["volunteer-a"])
    if expiry:
        return offer, actors, trip_path, target_path, offer_path

    call("accept detour", "POST", offer_path + "/accept", 200, code=actors["volunteer_code"])
    first = movement(call, actors, trip_path, "dropoffs", 5)
    expect_fields(first, deliveredQuantity=5, onBoardQuantity=25)
    second = movement(call, actors, trip_path, "dropoffs", 15, offer_id)
    expect_fields(second, deliveredQuantity=20, onBoardQuantity=10)
    call("wrong hub cannot check in", "POST", trip_path + "/hub-check-in", 403,
         {"operationId": str(uuid4()), "quantity": 10}, code=demo_codes["hub"]["hub-a"])
    expect_fields(movement(call, actors, trip_path, "hub-check-in", 10),
                  returnedQuantity=10, status="completed")
    expect_fields(call("target delivered", "GET", target_path, 200, code=actors["target_code"]),
                  shortage=0, status="delivered")
    verify_hub(table, actors["hub"], 25)


def verify_hub(table, hub, available):
    result = table.get_item(Key={"pk": f"HUB#{hub}", "sk": "STOCK"}, ConsistentRead=True)["Item"]
    expect_fields(result, available=available, reserved=0)
    print(f"PASS isolated hub balance (available {available}, reserved 0)", flush=True)


def verify_volunteer_released(table, volunteer):
    record = table.get_item(Key={"pk": f"VOLUNTEER#{volunteer}", "sk": "METADATA"},
                            ConsistentRead=True)["Item"]
    if record.get("activeTripId") is not None or record.get("availability") != "available":
        raise SystemExit("FAIL volunteer was not released")
    print("PASS volunteer released", flush=True)


def verify_expiry(call, table, state):
    offer, actors, trip_path, target_path, offer_path = state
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
    late = call("reject late acceptance", "POST", offer_path + "/accept", 409, code=actors["volunteer_code"])
    expect_fields(late["offer"], status="expired")
    expect_fields(call("target requeued once", "GET", target_path, 200, code=actors["target_code"]),
                  status="pending_dispatch", shortage=15, version=3)
    expect_fields(movement(call, actors, trip_path, "dropoffs", 5), deliveredQuantity=5)
    expect_fields(movement(call, actors, trip_path, "hub-check-in", 25),
                  returnedQuantity=25, status="completed")
    verify_hub(table, actors["hub"], 40)


def verify_lifecycle_fixes(call, table):
    actors = isolate_actors(table)
    source_code = actors["source_code"]
    source = new_request(actors["source"], 30)
    source_path = f"/requests/{source['requestId']}"
    created = call("new request for edit tests", "POST", "/requests", 201, source, code=source_code)
    revised = call("edit stock and receiving window", "PATCH", source_path, 200, {
        "blanketsOnHand": 5,
        "incomingDeliveries": [{"quantity": 5, "expectedAt": (datetime.now(timezone.utc) + timedelta(minutes=15)).isoformat()}],
        "receivingEndsAt": (datetime.now(timezone.utc) + timedelta(hours=3)).isoformat(),
        "expectedVersion": created["version"],
    }, code=source_code)
    expect_fields(revised, blanketsOnHand=5, shortage=20)
    call("reject unsupported edit", "PATCH", source_path, 400,
         {"unexpectedField": True, "expectedVersion": revised["version"]}, code=source_code)
    expired = new_request(actors["source"], 5, now=datetime.now(timezone.utc) - timedelta(days=1))
    call("create request with a past receiving window", "POST", "/requests", 201, expired, code=source_code)
    call("reject expired request dispatch", "POST", f"/requests/{expired['requestId']}/dispatch", 409,
         {"hubId": actors["hub"], "volunteerId": actors["volunteer"]}, code=source_code)

    trip = dispatch_trip(call, actors, source_path)
    expect_fields(trip, reservedQuantity=20)
    latest = call("read reserved request", "GET", source_path, 200, code=source_code)
    cancelled = call("cancel before pickup", "PATCH", source_path, 200,
                     {"blanketsNeeded": 0, "expectedVersion": latest["version"]}, code=source_code)
    expect_fields(cancelled, status="cancelled", shortage=0)
    expect_fields(call("read cancelled reservation", "GET", f"/trips/{trip['tripId']}", 200,
                       code=source_code), status="cancelled")
    verify_hub(table, actors["hub"], 45)
    verify_volunteer_released(table, actors["volunteer"])

    second = new_request(actors["source"], 30)
    second_path = f"/requests/{second['requestId']}"
    call("new request for mid-trip cancellation", "POST", "/requests", 201, second, code=source_code)
    trip = dispatch_trip(call, actors, second_path)
    trip_path = f"/trips/{trip['tripId']}"
    expect_fields(movement(call, actors, trip_path, "pickup", 30), onBoardQuantity=30)
    latest = call("read in-transit request", "GET", second_path, 200, code=source_code)
    cancelled = call("cancel during delivery", "PATCH", second_path, 200,
                     {"blanketsNeeded": 0, "expectedVersion": latest["version"]}, code=source_code)
    expect_fields(cancelled, status="cancelled", shortage=0)
    expect_fields(movement(call, actors, trip_path, "hub-check-in", 30),
                  returnedQuantity=30, deliveredQuantity=0)
    result = call("request stays cancelled at return", "GET", second_path, 200, code=source_code)
    expect_fields(result, status="cancelled", shortage=0)
    verify_hub(table, actors["hub"], 45)
    verify_volunteer_released(table, actors["volunteer"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--account", required=True, help="Expected AWS development account ID")
    parser.add_argument("--codes-file", required=True, type=Path)
    parser.add_argument("--profile")
    parser.add_argument("--hosted-origin", help="If configured, also verify CORS for this frontend origin")
    args = parser.parse_args()

    session = boto3.Session(profile_name=args.profile, region_name=REGION)
    outputs = development_stack(session, args.account)
    endpoint = api_endpoint(outputs["ApiUrl"])
    if f".{REGION}.amazonaws.com" not in endpoint:
        raise SystemExit("Unexpected API region")
    table = session.resource("dynamodb").Table(outputs["TableName"])
    added = seed_demo(table)
    print(f"Demo fixture records inserted: {added}. Existing records were preserved.", flush=True)
    codes = create_or_load_codes(args.codes_file)
    added_codes = provision_demo_logins(table, codes)
    print(f"Demo login records inserted: {added_codes}. Existing codes were preserved.", flush=True)

    origins = ["http://localhost:5173"]
    if args.hosted_origin:
        origins.append(args.hosted_origin)
    verify_board_and_cors(endpoint, codes, origins)
    call = bearer_http(endpoint)
    pending = offer_scenario(call, table, codes, expiry=True)
    offer_scenario(call, table, codes, expiry=False)
    verify_lifecycle_fixes(call, table)
    verify_expiry(call, table, pending)
    print("PASS Sydney browser-authenticated backend, lifecycle fixes and scheduled expiry", flush=True)


if __name__ == "__main__":
    main()
