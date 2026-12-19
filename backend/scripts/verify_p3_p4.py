"""Verify P3/P4 on the Sydney stack with isolated synthetic actors and stock."""

import argparse
import secrets
import time
from uuid import uuid4

import boto3

from .demo_login import REGION, development_stack, provision_code
from .verify_release import bearer_http, expect_fields, isolate_actors, movement, new_request, verify_hub


def second_volunteer(table, actors):
    identifier = "volunteer-smoke-second-" + actors["volunteer"].rsplit("-", 1)[-1]
    table.put_item(Item={"pk": f"VOLUNTEER#{identifier}", "sk": "METADATA", "volunteerId": identifier,
                         "location": {"x": 9, "y": 4}, "capacity": 30, "availability": "available",
                         "consecutiveTrips": 0, "isSmokeTest": True}, ConditionExpression="attribute_not_exists(pk)")
    code = secrets.token_urlsafe(32)
    provision_code(table, "volunteer", identifier, code)
    return {actors["volunteer"]: actors["volunteer_code"], identifier: code}


def start_job(call, table):
    actors = isolate_actors(table)
    codes = second_volunteer(table, actors)
    source = new_request(actors["source"], 30)
    path = f"/requests/{source['requestId']}"
    call("new isolated request", "POST", "/requests", 201, source, code=actors["source_code"])
    result = call("automatic ranking and stock hold", "POST", path + "/auto-dispatch", 201, code=actors["source_code"])
    trip = result["trip"]
    expect_fields(trip, status="awaiting_acceptance", jobStatus="pending", reservedQuantity=30)
    assert len(result["candidates"]) == 2 and sum(candidate.get("selected", False) for candidate in result["candidates"]) == 1
    return actors, codes, path, trip


def current_trip(call, path, actors):
    request = call("read current assignment", "GET", path, 200, code=actors["source_code"])
    trip = call("read selected trip", "GET", f"/trips/{request['tripId']}", 200, code=actors["source_code"])
    return request, trip


def verify_accept_and_claim(call, table):
    actors, codes, path, first = start_job(call, table)
    first_path = f"/trips/{first['tripId']}"
    call("decline initial assignment", "POST", first_path + "/decline", 200, code=codes[first["volunteerId"]])
    request, trip = current_trip(call, path, actors)
    assert trip["volunteerId"] != first["volunteerId"]
    trip_path = f"/trips/{trip['tripId']}"
    driver = codes[trip["volunteerId"]]
    call("wrong volunteer denied", "POST", trip_path + "/accept", 403, code=codes[first["volunteerId"]])
    call("accept replacement assignment", "POST", trip_path + "/accept", 200, code=driver)
    actors["volunteer_code"] = driver
    movement(call, actors, trip_path, "pickup", 30)
    request, _ = current_trip(call, path, actors)
    call("request reduced from 30 to 5", "PATCH", path, 200,
         {"blanketsNeeded": 5, "expectedVersion": request["version"]}, code=actors["source_code"])
    nearby = call("nearby spare blankets", "GET", "/surplus", 200, code=actors["target_code"])["surplus"]
    assert any(item["tripId"] == trip["tripId"] and item["quantity"] == 25 for item in nearby)
    claim = {"requestId": str(uuid4()), "offerId": str(uuid4()), "quantity": 15, "requeueOnFailure": True}
    offer = call("claim without prior request", "POST", f"/surplus/{trip['tripId']}/claim", 201, claim, code=actors["target_code"])
    call("retry identical claim", "POST", f"/surplus/{trip['tripId']}/claim", 200, claim, code=actors["target_code"])
    call("accept detour", "POST", trip_path + f"/offers/{offer['offerId']}/accept", 200, code=driver)
    movement(call, actors, trip_path, "dropoffs", 5)
    movement(call, actors, trip_path, "dropoffs", 15, offer_id=offer["offerId"])
    movement(call, actors, trip_path, "hub-check-in", 10)
    verify_hub(table, actors["hub"], 25)
    volunteer = table.get_item(Key={"pk": f"VOLUNTEER#{trip['volunteerId']}", "sk": "METADATA"}, ConsistentRead=True)["Item"]
    assert volunteer["tripsToday"] == 1
    call("off shift", "PATCH", "/volunteers/me/shift", 200, {"onShift": False}, code=driver)
    call("on shift", "PATCH", "/volunteers/me/shift", 200, {"onShift": True}, code=driver)


def verify_confirmations(call, table):
    actors = isolate_actors(table)
    table.update_item(Key={"pk": f"HUB#{actors['hub']}", "sk": "STOCK"}, UpdateExpression="SET #available = :n",
                      ExpressionAttributeNames={"#available": "available"}, ExpressionAttributeValues={":n": 150})
    table.update_item(Key={"pk": f"VOLUNTEER#{actors['volunteer']}", "sk": "METADATA"}, UpdateExpression="SET #capacity = :n",
                      ExpressionAttributeNames={"#capacity": "capacity"}, ExpressionAttributeValues={":n": 150})
    request = new_request(actors["source"], 100)
    path = f"/requests/{request['requestId']}"
    call("create bulk request", "POST", "/requests", 201, request, code=actors["source_code"])
    trip = call("reserve bulk request", "POST", path + "/dispatch", 201,
                {"hubId": actors["hub"], "volunteerId": actors["volunteer"]}, code=actors["source_code"])
    trip_path = f"/trips/{trip['tripId']}"
    table.update_item(Key={"pk": f"REQUEST#{request['requestId']}", "sk": "METADATA"},
                      UpdateExpression="SET #request.confirmedAt = :old",
                      ExpressionAttributeNames={"#request": "request"}, ExpressionAttributeValues={":old": int(time.time()) - 901})
    call("stale confirmation rejects pickup", "POST", trip_path + "/pickup", 409,
         {"operationId": str(uuid4()), "quantity": 100}, code=actors["hub_code"])
    current, _ = current_trip(call, path, actors)
    current = call("refresh request confirmation", "POST", path + "/confirm", 200,
                   {"expectedVersion": current["version"]}, code=actors["source_code"])
    call("missing phone confirmation rejects bulk pickup", "POST", trip_path + "/pickup", 409,
         {"operationId": str(uuid4()), "quantity": 100}, code=actors["hub_code"])
    call("record phone confirmation", "POST", path + "/confirm", 200,
         {"expectedVersion": current["version"], "phoneConfirmed": True}, code=actors["source_code"])
    movement(call, actors, trip_path, "pickup", 100)
    movement(call, actors, trip_path, "dropoffs", 100)
    movement(call, actors, trip_path, "hub-check-in", 0)


def verify_scheduled_expiry(call, table, pending):
    actors, codes, path, first = pending
    print("Waiting for the automatic job expiry scheduler.", flush=True)
    deadline = first["jobExpiresAt"] + 120
    while time.time() < deadline:
        current = table.get_item(Key={"pk": f"TRIP#{first['tripId']}", "sk": "METADATA"}, ConsistentRead=True)["Item"]["trip"]
        if current["jobStatus"] == "expired":
            break
        time.sleep(5)
    else:
        raise SystemExit("FAIL scheduled expiry was not observed in DynamoDB")
    print("PASS scheduled job expiry observed in DynamoDB", flush=True)
    call("reject late job acceptance", "POST", f"/trips/{first['tripId']}/accept", 409, code=codes[first["volunteerId"]])
    request, trip = current_trip(call, path, actors)
    assert first["volunteerId"] != trip["volunteerId"] and trip["jobStatus"] == "pending"
    log = call("activity log", "GET", "/activity", 200, code=codes[first["volunteerId"]])["activity"]
    assert any(event.get("tripId") == first["tripId"] and event["httpStatus"] == 409 for event in log)
    call("cancel synthetic replacement offer", "PATCH", path, 200, {"blanketsNeeded": 0, "expectedVersion": request["version"]}, code=actors["source_code"])
    verify_hub(table, actors["hub"], 45)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--account", required=True)
    parser.add_argument("--profile")
    args = parser.parse_args()
    session = boto3.Session(profile_name=args.profile, region_name=REGION)
    outputs = development_stack(session, args.account)
    table = session.resource("dynamodb").Table(outputs["TableName"])
    call = bearer_http(outputs["ApiUrl"].rstrip("/"))
    pending = start_job(call, table)
    verify_accept_and_claim(call, table)
    verify_confirmations(call, table)
    verify_scheduled_expiry(call, table, pending)
    print("PASS live P3/P4 release checks", flush=True)


if __name__ == "__main__":
    main()
