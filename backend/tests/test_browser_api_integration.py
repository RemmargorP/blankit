"""Exercise the browser authorizer and the public requests Lambda together."""

import hashlib
import json
import os
import secrets
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch
from uuid import uuid4

import boto3
from moto import mock_aws

from functools import partial
from pathlib import Path
from scripts.seed_demo import seed_demo as seed_catalog
seed_demo = partial(seed_catalog, fixture_path=Path(__file__).with_name("dispatch_test_fixtures.json"))
from src import browser_auth, requests_api


class BrowserApiCase(unittest.TestCase):
    seed = staticmethod(seed_demo)
    actor_count = 22

    def setUp(self):
        mock = mock_aws()
        mock.start()
        self.addCleanup(mock.stop)
        environment = patch.dict(os.environ, {
            "BLANKET_RUN_TABLE": "browser-integration",
            "AWS_DEFAULT_REGION": "ap-southeast-2",
        })
        environment.start()
        self.addCleanup(environment.stop)
        requests_api.request_table.cache_clear()
        self.addCleanup(requests_api.request_table.cache_clear)
        self.table = boto3.resource("dynamodb").create_table(
            TableName="browser-integration",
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
        self.assertEqual(self.seed(self.table), self.actor_count)
        self.codes = {}
        for item in self.table.scan()["Items"]:
            if item["pk"].startswith("NETWORK#"):
                continue
            entity_id = item["pk"].split("#", 1)[1]
            code = secrets.token_urlsafe(32)
            digest = hashlib.sha256(code.encode("ascii")).hexdigest()
            self.codes[entity_id] = code
            self.table.put_item(Item={
                "pk": f"LOGIN#{digest}",
                "sk": "METADATA",
                "role": entity_id.split("-", 1)[0],
                "entityId": entity_id,
            })

    def invoke(self, route, actor=None, payload=None, **arguments):
        event = {"routeKey": route, "pathParameters": arguments}
        if payload is not None:
            event["body"] = json.dumps(payload)
        if actor is not None:
            headers = {"authorization": "Bearer " + self.codes[actor]}
            authorization = browser_auth.handler({"headers": headers}, None)
            self.assertTrue(authorization["isAuthorized"])
            event["headers"] = headers
            event["requestContext"] = {"authorizer": {"lambda": authorization["context"]}}
        result = requests_api.handler(event, None)
        self.assertEqual(result["headers"]["content-type"], "application/json")
        return result["statusCode"], json.loads(result["body"])

    def call(self, route, actor, expected, payload=None, **arguments):
        status, body = self.invoke(route, actor, payload, **arguments)
        self.assertEqual(status, expected, f"{actor} {route}: {body}")
        return body

    @staticmethod
    def new_request(shelter, quantity):
        now = datetime.now(timezone.utc).replace(microsecond=0)
        return {
            "requestId": str(uuid4()),
            "shelterId": shelter,
            "blanketsNeeded": quantity,
            "blanketsOnHand": 0,
            "incomingDeliveries": [],
            "receivingStartsAt": (now - timedelta(minutes=5)).isoformat(),
            "receivingEndsAt": (now + timedelta(hours=4)).isoformat(),
            "neededBy": (now + timedelta(hours=4)).isoformat(),
        }

    def move(self, action, actor, trip_id, quantity, expected=200, **fields):
        return self.call(
            f"POST /trips/{{tripId}}/{action}", actor, expected,
            {"operationId": str(uuid4()), "quantity": quantity, **fields}, tripId=trip_id,
        )

    def prepare_pending_offer(self, exercise_denials=False):
        source = self.new_request("shelter-a", 30)
        target = self.new_request("shelter-b", 15)
        source_id, target_id = source["requestId"], target["requestId"]
        if exercise_denials:
            self.call("POST /requests", "shelter-b", 403, source)
            self.call("POST /requests", "hub-d", 403, source)
        self.call("POST /requests", "shelter-a", 201, source)
        self.call("POST /requests", "shelter-b", 201, target)
        assignment = {"hubId": "hub-d", "volunteerId": "volunteer-a"}
        if exercise_denials:
            self.call("POST /requests/{requestId}/dispatch", "volunteer-b", 403, assignment, requestId=source_id)
            self.call("POST /requests/{requestId}/dispatch", "hub-b", 403, assignment, requestId=source_id)
        trip = self.call("POST /requests/{requestId}/dispatch", "hub-d", 201, assignment, requestId=source_id)
        trip_id = trip["tripId"]
        if exercise_denials:
            self.move("pickup", "hub-b", trip_id, 30, expected=403)
        self.move("pickup", "hub-d", trip_id, 30)
        current = self.call("GET /requests/{requestId}", "shelter-a", 200, requestId=source_id)
        revision = {"blanketsNeeded": 5, "expectedVersion": current["version"]}
        if exercise_denials:
            self.call("PATCH /requests/{requestId}", "shelter-b", 403, revision, requestId=source_id)
        changed = self.call("PATCH /requests/{requestId}", "shelter-a", 200, revision, requestId=source_id)
        self.assertEqual(changed["shortage"], 5)
        offer = {
            "offerId": str(uuid4()),
            "targetRequestId": target_id,
            "quantity": 15,
            "position": {"x": 3, "y": 2},
            "requeueOnFailure": True,
        }
        if exercise_denials:
            self.call("POST /trips/{tripId}/offers", "shelter-a", 403, offer, tripId=trip_id)
            self.call("POST /trips/{tripId}/offers", "volunteer-a", 403, offer, tripId=trip_id)
        pending = self.call("POST /trips/{tripId}/offers", "shelter-b", 201, offer, tripId=trip_id)
        self.assertEqual(pending["status"], "pending")
        return source_id, target_id, trip_id, offer["offerId"]


class BrowserApiIntegrationTests(BrowserApiCase):
    def test_rejects_anonymous_and_untrusted_identity(self):
        self.call("GET /board", None, 401)
        self.call("POST /requests", None, 401, self.new_request("shelter-a", 1))
        result = browser_auth.handler({"headers": {"authorization": "Bearer " + secrets.token_urlsafe(32)}}, None)
        self.assertEqual(result, {"isAuthorized": False})
        raw = requests_api.handler({
            "routeKey": "GET /board",
            "headers": {"Authorization": "Bearer " + self.codes["shelter-a"]},
        }, None)
        self.assertEqual(raw["statusCode"], 401)

    def test_browser_roles_cover_full_trip_and_board_scope(self):
        source_id, target_id, trip_id, offer_id = self.prepare_pending_offer(exercise_denials=True)
        driver_board = self.call("GET /board", "volunteer-a", 200)
        self.assertEqual(driver_board["actor"], {"role": "volunteer", "entityId": "volunteer-a"})
        self.assertEqual({item["requestId"] for item in driver_board["requests"]}, {source_id, target_id})
        self.assertEqual([item["tripId"] for item in driver_board["trips"]], [trip_id])
        self.assertEqual([item["offerId"] for item in driver_board["offers"]], [offer_id])
        self.assertEqual(tuple(len(driver_board[field]) for field in ("hubs", "shelters", "volunteers")), (4, 8, 10))
        self.assertEqual(driver_board["offers"][0]["status"], "pending")
        for code in self.codes.values():
            self.assertNotIn(code, json.dumps(driver_board))

        shelter_board = self.call("GET /board", "shelter-b", 200)
        self.assertEqual([item["requestId"] for item in shelter_board["requests"]], [target_id])
        self.assertEqual([item["tripId"] for item in shelter_board["trips"]], [trip_id])
        self.call("GET /requests/{requestId}", "shelter-b", 404, requestId=source_id)
        self.call("GET /trips/{tripId}/offers/{offerId}", "shelter-b", 200, tripId=trip_id, offerId=offer_id)
        other_board = self.call("GET /board", "volunteer-b", 200)
        self.assertEqual(other_board["requests"], [])
        self.assertEqual(other_board["trips"], [])
        self.assertEqual(other_board["offers"], [])
        self.call("GET /trips/{tripId}", "volunteer-b", 404, tripId=trip_id)

        accept = "POST /trips/{tripId}/offers/{offerId}/accept"
        for actor in ("volunteer-b", "shelter-b", "hub-d"):
            self.call(accept, actor, 403, tripId=trip_id, offerId=offer_id)
        accepted = self.call(accept, "volunteer-a", 200, tripId=trip_id, offerId=offer_id)
        self.assertEqual(accepted["status"], "accepted")
        self.move("dropoffs", "hub-d", trip_id, 5, expected=403)
        self.move("dropoffs", "volunteer-b", trip_id, 5, expected=403)
        first_stop = self.move("dropoffs", "volunteer-a", trip_id, 5)
        self.assertEqual(first_stop["onBoardQuantity"], 25)
        second_stop = self.move("dropoffs", "volunteer-a", trip_id, 15, offerId=offer_id)
        self.assertEqual(second_stop["onBoardQuantity"], 10)
        self.move("hub-check-in", "volunteer-a", trip_id, 10, expected=403)
        self.move("hub-check-in", "hub-b", trip_id, 10, expected=403)
        completed = self.move("hub-check-in", "hub-d", trip_id, 10)
        self.assertEqual(completed["status"], "completed")
        self.call("GET /trips/{tripId}", "shelter-b", 200, tripId=trip_id)
        status = self.call("GET /requests/{requestId}", "shelter-b", 200, requestId=target_id)
        self.assertEqual((status["shortage"], status["status"]), (0, "delivered"))
        hub_board = self.call("GET /board", "hub-d", 200)
        hub = next(item for item in hub_board["hubs"] if item["hubId"] == "hub-d")
        self.assertEqual((hub["available"], hub["reserved"]), (25, 0))
        self.assertEqual(hub_board["trips"][0]["status"], "completed")

    def test_auto_dispatch_declines_reassigns_and_counts_completed_trip(self):
        payload = self.new_request("shelter-a", 10)
        identifier = payload["requestId"]
        self.call("POST /requests", "shelter-a", 201, payload)
        result = self.call("POST /requests/{requestId}/auto-dispatch", "shelter-a", 201, requestId=identifier)
        first = result["trip"]
        self.assertEqual(len(result["candidates"]), 10)
        self.assertEqual(first["status"], "awaiting_acceptance")
        self.assertEqual(sum(item.get("selected", False) for item in result["candidates"]), 1)
        self.move("pickup", first["hubId"], first["tripId"], 10, expected=409)
        self.call("POST /trips/{tripId}/decline", first["volunteerId"], 200, tripId=first["tripId"])
        request = self.call("GET /requests/{requestId}", "shelter-a", 200, requestId=identifier)
        second = self.call("GET /trips/{tripId}", "shelter-a", 200, tripId=request["tripId"])
        self.assertNotEqual(first["volunteerId"], second["volunteerId"])
        self.call("POST /trips/{tripId}/accept", first["volunteerId"], 409, tripId=first["tripId"])
        self.call("POST /trips/{tripId}/accept", second["volunteerId"], 200, tripId=second["tripId"])
        self.move("pickup", second["hubId"], second["tripId"], 10)
        self.move("dropoffs", second["volunteerId"], second["tripId"], 10)
        self.move("hub-check-in", second["hubId"], second["tripId"], 0)
        board = self.call("GET /board", second["volunteerId"], 200)
        volunteer = next(item for item in board["volunteers"] if item["volunteerId"] == second["volunteerId"])
        self.assertEqual(volunteer["tripsToday"], 1)
        log = self.call("GET /activity", first["volunteerId"], 200)["activity"]
        self.assertTrue(any(event["httpStatus"] == 409 and event["action"].endswith("/accept") for event in log))

    def test_auto_dispatch_timer_expires_and_reassigns(self):
        payload = self.new_request("shelter-a", 10)
        identifier = payload["requestId"]
        self.call("POST /requests", "shelter-a", 201, payload)
        first = self.call("POST /requests/{requestId}/auto-dispatch", "shelter-a", 201, requestId=identifier)["trip"]
        with patch("src.trips.now_epoch", return_value=first["jobExpiresAt"]):
            result = requests_api.handler({"action": "expireDetourOffers"}, None)
            self.assertEqual(result["jobsExpired"], 1)
            self.call("POST /trips/{tripId}/accept", first["volunteerId"], 409, tripId=first["tripId"])
        request = self.call("GET /requests/{requestId}", "shelter-a", 200, requestId=identifier)
        self.assertNotEqual(request["volunteerId"], first["volunteerId"])

    def test_surplus_discovery_and_atomic_claim_without_existing_request(self):
        source = self.new_request("shelter-a", 30)
        identifier = source["requestId"]
        self.call("POST /requests", "shelter-a", 201, source)
        trip = self.call("POST /requests/{requestId}/dispatch", "hub-d", 201,
                         {"hubId": "hub-d", "volunteerId": "volunteer-a"}, requestId=identifier)
        trip_id = trip["tripId"]
        self.move("pickup", "hub-d", trip_id, 30)
        current = self.call("GET /requests/{requestId}", "shelter-a", 200, requestId=identifier)
        self.call("PATCH /requests/{requestId}", "shelter-a", 200, {"blanketsNeeded": 5, "expectedVersion": current["version"]}, requestId=identifier)
        available = self.call("GET /surplus", "shelter-b", 200)["surplus"]
        self.assertEqual([(item["tripId"], item["quantity"]) for item in available], [(trip_id, 25)])
        claim = {"requestId": str(uuid4()), "offerId": str(uuid4()), "quantity": 15, "requeueOnFailure": True}
        offer = self.call("POST /surplus/{tripId}/claim", "shelter-b", 201, claim, tripId=trip_id)
        self.assertEqual(offer["status"], "pending")
        self.assertEqual(self.call("POST /surplus/{tripId}/claim", "shelter-b", 200, claim, tripId=trip_id), offer)
        rejected = dict(claim, requestId=str(uuid4()), offerId=str(uuid4()))
        self.call("POST /surplus/{tripId}/claim", "shelter-c", 409, rejected, tripId=trip_id)
        self.assertNotIn("Item", self.table.get_item(Key={"pk": "REQUEST#" + rejected["requestId"], "sk": "METADATA"}))
        self.call("POST /trips/{tripId}/offers/{offerId}/accept", "volunteer-a", 200, tripId=trip_id, offerId=offer["offerId"])
        self.move("dropoffs", "volunteer-a", trip_id, 5)
        self.move("dropoffs", "volunteer-a", trip_id, 15, offerId=offer["offerId"])
        self.move("hub-check-in", "hub-d", trip_id, 10)

    def test_shift_reconfirmation_and_phone_confirmation(self):
        self.call("PATCH /volunteers/me/shift", "volunteer-a", 200, {"onShift": False})
        payload = self.new_request("shelter-a", 100)
        identifier = payload["requestId"]
        created = self.call("POST /requests", "shelter-a", 201, payload)
        self.table.update_item(Key={"pk": "HUB#hub-d", "sk": "STOCK"}, UpdateExpression="SET #a = :n",
                               ExpressionAttributeNames={"#a": "available"}, ExpressionAttributeValues={":n": 150})
        self.table.update_item(Key={"pk": "VOLUNTEER#volunteer-a", "sk": "METADATA"}, UpdateExpression="SET #capacity = :n",
                               ExpressionAttributeNames={"#capacity": "capacity"}, ExpressionAttributeValues={":n": 150})
        assignment = {"hubId": "hub-d", "volunteerId": "volunteer-a"}
        self.call("POST /requests/{requestId}/dispatch", "hub-d", 409, assignment, requestId=identifier)
        self.call("PATCH /volunteers/me/shift", "volunteer-a", 200, {"onShift": True})
        trip = self.call("POST /requests/{requestId}/dispatch", "hub-d", 201, assignment, requestId=identifier)
        self.call("PATCH /volunteers/me/shift", "volunteer-a", 409, {"onShift": False})
        with patch("src.trips.now_epoch", return_value=created["confirmedAt"] + 901):
            self.move("pickup", "hub-d", trip["tripId"], 100, expected=409)
            current = self.call("GET /requests/{requestId}", "shelter-a", 200, requestId=identifier)
            confirmed = self.call("POST /requests/{requestId}/confirm", "shelter-a", 200,
                                  {"expectedVersion": current["version"]}, requestId=identifier)
            self.move("pickup", "hub-d", trip["tripId"], 100, expected=409)
            self.call("POST /requests/{requestId}/confirm", "shelter-a", 200,
                      {"expectedVersion": confirmed["version"], "phoneConfirmed": True}, requestId=identifier)
            self.move("pickup", "hub-d", trip["tripId"], 100)


if __name__ == "__main__":
    unittest.main()
