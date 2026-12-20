import hashlib
import json
import os
import unittest
from datetime import datetime, timezone
from unittest.mock import patch
from uuid import uuid4

import boto3
from moto import mock_aws

from functools import partial
from pathlib import Path
from scripts.seed_demo import seed_demo as seed_catalog
seed_demo = partial(seed_catalog, fixture_path=Path(__file__).with_name("dispatch_test_fixtures.json"))
from src import board, browser_auth


class BrowserAuthTests(unittest.TestCase):
    def setUp(self):
        mock = mock_aws()
        mock.start()
        self.addCleanup(mock.stop)
        environment = patch.dict(os.environ, {"BLANKET_RUN_TABLE": "browser-demo", "AWS_DEFAULT_REGION": "ap-southeast-2"})
        environment.start()
        self.addCleanup(environment.stop)
        self.table = boto3.resource("dynamodb").create_table(
            TableName="browser-demo",
            BillingMode="PAY_PER_REQUEST",
            AttributeDefinitions=[{"AttributeName": "pk", "AttributeType": "S"}, {"AttributeName": "sk", "AttributeType": "S"}],
            KeySchema=[{"AttributeName": "pk", "KeyType": "HASH"}, {"AttributeName": "sk", "KeyType": "RANGE"}],
        )
        seed_demo(self.table)
        self.request_id = str(uuid4())
        self.target_id = str(uuid4())
        self.unrelated_id = str(uuid4())
        self.trip_id = str(uuid4())
        self.offer_id = str(uuid4())
        self.request = dict(
            requestId=self.request_id, shelterId="shelter-a", status="out_for_delivery",
            hubId="hub-a", volunteerId="volunteer-a", tripId=self.trip_id, shortage=5,
        )
        self.target = dict(
            requestId=self.target_id, shelterId="shelter-b", status="awaiting_volunteer",
            detourTripId=self.trip_id, activeOfferId=self.offer_id, shortage=15,
        )
        self.unrelated = dict(requestId=self.unrelated_id, shelterId="shelter-c", status="pending_dispatch", shortage=10)
        self.trip = dict(
            tripId=self.trip_id, requestId=self.request_id, shelterId="shelter-a", status="out_for_delivery",
            hubId="hub-a", volunteerId="volunteer-a", activeOfferId=self.offer_id,
        )
        self.offer = dict(
            tripId=self.trip_id, offerId=self.offer_id, targetRequestId=self.target_id, shelterId="shelter-b",
            status="pending", quantity=15,
        )
        for request in (self.request, self.target, self.unrelated):
            self.table.put_item(Item={"pk": f"REQUEST#{request['requestId']}", "sk": "METADATA", "request": request})
        self.table.put_item(Item={"pk": f"TRIP#{self.trip_id}", "sk": "METADATA", "trip": self.trip})
        self.table.put_item(Item={"pk": f"TRIP#{self.trip_id}", "sk": f"OFFER#{self.offer_id}", "offer": self.offer})

    @staticmethod
    def event(role, entity, **arguments):
        return {
            "requestContext": {"authorizer": {"lambda": {"role": role, "entityId": entity}}},
            "pathParameters": arguments,
        }

    def allowed(self, route, role, entity, payload=None, **arguments):
        self.assertEqual(
            browser_auth.authorize_route(self.table, self.event(role, entity, **arguments), route, payload),
            (role, entity),
        )

    def denied(self, route, role, entity, status=403, payload=None, **arguments):
        with self.assertRaises(browser_auth.AccessDenied) as result:
            browser_auth.authorize_route(self.table, self.event(role, entity, **arguments), route, payload)
        self.assertEqual(result.exception.status_code, status)

    def test_authorizer_matches_hash_and_rejects_unregistered_codes(self):
        code = "test-only-code-that-is-long-enough"
        digest = hashlib.sha256(code.encode("ascii")).hexdigest()
        self.table.put_item(Item={
            "pk": f"LOGIN#{digest}", "sk": "METADATA", "role": "shelter", "entityId": "shelter-a",
        })
        event = {"headers": {"Authorization": "Bearer " + code}}
        self.assertEqual(browser_auth.handler(event, None), {
            "isAuthorized": True, "context": {"role": "shelter", "entityId": "shelter-a"},
        })
        for header in (None, "", "Basic " + code, "Bearer invalid", "Bearer " + "7" * 32):
            self.assertEqual(browser_auth.handler({"headers": {"authorization": header}}, None), {"isAuthorized": False})
        duplicate_headers = {"authorization": f"Bearer {code}", "Authorization": f"Bearer {code}"}
        self.assertEqual(browser_auth.handler({"headers": duplicate_headers}, None), {"isAuthorized": False})

    def test_rejects_untrusted_roles_and_request_body_identity(self):
        with self.assertRaises(browser_auth.AccessDenied) as result:
            browser_auth.authorize_route(self.table, {}, "GET /board")
        self.assertEqual(result.exception.status_code, 401)
        self.denied("GET /board", "admin", "shelter-a", status=401)
        self.allowed("POST /requests", "shelter", "shelter-a", {"shelterId": "shelter-a"})
        self.denied("POST /requests", "shelter", "shelter-a", payload={"shelterId": "shelter-b"})
        self.denied("POST /requests", "hub", "hub-a", payload={"shelterId": "shelter-a"})
        self.allowed("PATCH /requests/{requestId}", "shelter", "shelter-a", requestId=self.request_id)
        self.denied("PATCH /requests/{requestId}", "volunteer", "volunteer-a", requestId=self.request_id)
        self.denied("PATCH /requests/{requestId}", "shelter", "shelter-b", requestId=self.request_id)

    def test_manual_dispatch_only_for_matching_actors_and_visible_requests(self):
        route = "POST /requests/{requestId}/dispatch"
        payload = {"hubId": "hub-a", "volunteerId": "volunteer-a"}
        self.allowed(route, "shelter", "shelter-c", payload, requestId=self.unrelated_id)
        self.allowed(route, "hub", "hub-a", payload, requestId=self.unrelated_id)
        self.allowed(route, "volunteer", "volunteer-a", payload, requestId=self.unrelated_id)
        self.denied(route, "hub", "hub-b", payload=payload, requestId=self.unrelated_id)
        self.denied(route, "volunteer", "volunteer-b", payload=payload, requestId=self.unrelated_id)
        self.denied(route, "shelter", "shelter-a", payload=payload, requestId=self.unrelated_id)
        self.denied(route, "hub", "hub-does-not-exist", payload=dict(payload, hubId="hub-does-not-exist"), requestId=self.unrelated_id)

    def test_trip_and_offer_permission_checks(self):
        for role, entity in (("hub", "hub-a"), ("volunteer", "volunteer-a"),
                             ("shelter", "shelter-a"), ("shelter", "shelter-b")):
            self.allowed("GET /trips/{tripId}", role, entity, tripId=self.trip_id)
            self.allowed("GET /trips/{tripId}/offers/{offerId}", role, entity, tripId=self.trip_id, offerId=self.offer_id)
        self.denied("GET /trips/{tripId}", "shelter", "shelter-c", status=404, tripId=self.trip_id)
        self.denied("GET /trips/{tripId}", "shelter", "shelter-c", status=404, tripId=str(uuid4()))
        self.allowed("GET /requests/{requestId}", "volunteer", "volunteer-a", requestId=self.target_id)
        self.denied("GET /requests/{requestId}", "volunteer", "volunteer-b", status=404, requestId=self.target_id)
        self.allowed("POST /trips/{tripId}/pickup", "hub", "hub-a", tripId=self.trip_id)
        self.allowed("POST /trips/{tripId}/pickup", "volunteer", "volunteer-a", tripId=self.trip_id)
        self.denied("POST /trips/{tripId}/pickup", "hub", "hub-b", tripId=self.trip_id)
        self.allowed("POST /trips/{tripId}/dropoffs", "volunteer", "volunteer-a", tripId=self.trip_id)
        self.denied("POST /trips/{tripId}/dropoffs", "hub", "hub-a", tripId=self.trip_id)
        self.allowed("POST /trips/{tripId}/hub-check-in", "hub", "hub-a", tripId=self.trip_id)
        self.denied("POST /trips/{tripId}/hub-check-in", "volunteer", "volunteer-a", tripId=self.trip_id)
        self.allowed("POST /trips/{tripId}/offers", "shelter", "shelter-b",
                     {"targetRequestId": self.target_id}, tripId=self.trip_id)
        self.denied("POST /trips/{tripId}/offers", "shelter", "shelter-a",
                    payload={"targetRequestId": self.target_id}, tripId=self.trip_id)
        for verb in ("accept", "decline"):
            route = "POST /trips/{tripId}/offers/{offerId}/" + verb
            self.allowed(route, "volunteer", "volunteer-a", tripId=self.trip_id, offerId=self.offer_id)
            self.denied(route, "volunteer", "volunteer-b", tripId=self.trip_id, offerId=self.offer_id)
            self.denied(route, "shelter", "shelter-b", tripId=self.trip_id, offerId=self.offer_id)

    def test_board_filters_roles_paginates_and_hides_internal_records(self):
        self.table.put_item(Item={"pk": "LOGIN#private-hash", "sk": "METADATA", "role": "shelter", "entityId": "shelter-a"})
        self.table.put_item(Item={"pk": f"TRIP#{self.trip_id}", "sk": "ACTION#internal", "result": "not exposed"})
        self.table.put_item(Item={"pk": "HUB#hub-smoke-test", "sk": "STOCK", "hubId": "hub-smoke-test", "isSmokeTest": True})
        self.table.put_item(Item={"pk": "VOLUNTEER#volunteer-smoke-test", "sk": "METADATA", "volunteerId": "volunteer-smoke-test", "isSmokeTest": True})
        smoke_request_id, smoke_trip_id, smoke_target_id = (str(uuid4()) for _ in range(3))
        smoke_request = dict(requestId=smoke_request_id, shelterId="shelter-a", status="assigned",
                             hubId="hub-smoke-test", volunteerId="volunteer-smoke-test", tripId=smoke_trip_id)
        smoke_target = dict(requestId=smoke_target_id, shelterId="shelter-b", status="pending_dispatch")
        smoke_trip = dict(tripId=smoke_trip_id, requestId=smoke_request_id, shelterId="shelter-a",
                          hubId="hub-smoke-test", volunteerId="volunteer-smoke-test")
        smoke_offer = dict(offerId=str(uuid4()), tripId=smoke_trip_id, shelterId="shelter-b", targetRequestId=smoke_target_id)
        for request in (smoke_request, smoke_target):
            self.table.put_item(Item={"pk": f"REQUEST#{request['requestId']}", "sk": "METADATA", "request": request})
        self.table.put_item(Item={"pk": f"TRIP#{smoke_trip_id}", "sk": "METADATA", "trip": smoke_trip})
        self.table.put_item(Item={"pk": f"TRIP#{smoke_trip_id}", "sk": f"OFFER#{smoke_offer['offerId']}", "offer": smoke_offer})
        native_scan = self.table.scan
        with patch.object(self.table, "scan", side_effect=lambda **kwargs: native_scan(Limit=3, **kwargs)):
            source_board = board.get_board(self.table, "shelter", "shelter-a")
            target_board = board.get_board(self.table, "shelter", "shelter-b")
            driver_board = board.get_board(self.table, "volunteer", "volunteer-a")
            unrelated_board = board.get_board(self.table, "volunteer", "volunteer-b")

        self.assertEqual((len(source_board["hubs"]), len(source_board["shelters"]), len(source_board["volunteers"])), (4, 8, 10))
        self.assertEqual(source_board["actor"], {"role": "shelter", "entityId": "shelter-a"})
        self.assertLess(abs(source_board["serverTime"] - int(datetime.now(timezone.utc).timestamp() * 1000)), 5000)
        self.assertEqual(source_board["requests"], [self.request])
        self.assertEqual(target_board["requests"], [self.target])
        self.assertEqual(target_board["trips"], [self.trip])
        self.assertEqual(target_board["offers"], [self.offer])
        self.assertEqual({item["requestId"] for item in driver_board["requests"]},
                         {self.request_id, self.target_id, self.unrelated_id})
        self.assertEqual(unrelated_board["requests"], [self.unrelated])
        self.assertEqual(unrelated_board["trips"], [])
        self.assertEqual(unrelated_board["offers"], [])
        dumped = json.dumps(source_board, default=str)
        for secret in ("private-hash", "ACTION#", "not exposed", "hub-smoke-test", smoke_request_id, smoke_target_id):
            self.assertNotIn(secret, dumped)
        self.assertNotIn(smoke_target_id, json.dumps(target_board, default=str))


if __name__ == "__main__":
    unittest.main()
