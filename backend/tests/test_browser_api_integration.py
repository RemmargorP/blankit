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

from scripts.seed_demo import seed_demo
from src import browser_auth, requests_api


class BrowserApiIntegrationTests(unittest.TestCase):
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
        self.assertEqual(seed_demo(self.table), 25)
        self.codes = {}
        for entity_id in ("shelter-a", "shelter-b", "shelter-c",
                          "hub-d", "hub-b", "volunteer-a", "volunteer-b"):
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
        self.assertEqual(tuple(len(driver_board[field]) for field in ("hubs", "shelters", "volunteers")), (7, 12, 6))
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


if __name__ == "__main__":
    unittest.main()
