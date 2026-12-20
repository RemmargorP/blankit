import json
import os
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch
from uuid import uuid4

import boto3
from moto import mock_aws

from demo.travel_times import travel_times
from functools import partial
from pathlib import Path
from scripts.seed_demo import seed_demo as seed_catalog
seed_demo = partial(seed_catalog, fixture_path=Path(__file__).with_name("dispatch_test_fixtures.json"))
from src import detours
from src.requests_api import handle_api_route as handler, request_table


class RequestsApiTests(unittest.TestCase):
    def setUp(self):
        fake_aws = mock_aws()
        fake_aws.start()
        self.addCleanup(fake_aws.stop)
        environment = patch.dict(os.environ, {
            "BLANKET_RUN_TABLE": "blanket-run-test",
            "AWS_DEFAULT_REGION": "us-east-1",
        })
        environment.start()
        self.addCleanup(environment.stop)
        request_table.cache_clear()
        self.addCleanup(request_table.cache_clear)
        boto3.resource("dynamodb").create_table(
            TableName=os.environ["BLANKET_RUN_TABLE"],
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
        start = datetime.now(timezone.utc).replace(microsecond=0)
        deadline = start + timedelta(hours=2)
        self.payload = {
            "requestId": str(uuid4()),
            "shelterId": "shelter-a",
            "blanketsNeeded": 40,
            "blanketsOnHand": 8,
            "neededBy": deadline.isoformat(),
            "receivingStartsAt": start.isoformat(),
            "receivingEndsAt": (deadline + timedelta(hours=2)).isoformat(),
            "incomingDeliveries": [
                {"quantity": 25, "expectedAt": (deadline + timedelta(minutes=1)).isoformat()},
                {"quantity": 12, "expectedAt": deadline.isoformat()},
            ],
        }

    def post(self, payload):
        return handler({"routeKey": "POST /requests", "body": json.dumps(payload)}, None)

    def get(self, identifier):
        return handler({
            "routeKey": "GET /requests/{requestId}",
            "pathParameters": {"requestId": identifier},
        }, None)

    def reserve(self, identifier, hub="hub-b", volunteer="volunteer-a"):
        return handler({
            "routeKey": "POST /requests/{requestId}/dispatch",
            "pathParameters": {"requestId": identifier},
            "body": json.dumps({"hubId": hub, "volunteerId": volunteer}),
        }, None)

    def record(self, pk, sk="METADATA"):
        return request_table().get_item(Key={"pk": pk, "sk": sk})["Item"]

    def move(self, trip_id, action, quantity, operation_id=None, offer_id=None):
        payload = {"operationId": operation_id or str(uuid4()), "quantity": quantity}
        if offer_id:
            payload["offerId"] = offer_id
        return handler({
            "routeKey": f"POST /trips/{{tripId}}/{action}",
            "pathParameters": {"tripId": trip_id},
            "body": json.dumps(payload),
        }, None)

    def new_trip(self, payload, hub="hub-b", volunteer="volunteer-a"):
        self.assertEqual(self.post(payload)["statusCode"], 201)
        reserved = self.reserve(payload["requestId"], hub, volunteer)
        self.assertEqual(reserved["statusCode"], 201)
        return json.loads(reserved["body"])["tripId"]

    def test_create_and_read_count_only_incoming_by_deadline(self):
        created = self.post(self.payload)
        found = self.get(self.payload["requestId"])
        self.assertEqual(created["statusCode"], 201)
        self.assertEqual(found["statusCode"], 200)
        self.assertEqual(json.loads(found["body"]), json.loads(created["body"]))
        self.assertEqual(json.loads(found["body"])["shortage"], 20)

    def test_same_id_can_be_retried_without_overwriting_request(self):
        self.assertEqual(self.post(self.payload)["statusCode"], 201)
        retry = dict(self.payload, incomingDeliveries=self.payload["incomingDeliveries"][::-1])
        self.assertEqual(self.post(retry)["statusCode"], 200)
        conflict = dict(self.payload, blanketsNeeded=50)
        self.assertEqual(self.post(conflict)["statusCode"], 409)
        self.assertEqual(json.loads(self.get(self.payload["requestId"])["body"])["shortage"], 20)

    def test_zero_shortage_does_not_enter_dispatch(self):
        result = self.post(dict(self.payload, blanketsNeeded=5))
        self.assertEqual(result["statusCode"], 201)
        request = json.loads(result["body"])
        self.assertEqual(request["shortage"], 0)
        self.assertEqual(request["status"], "no_shortage")

    def test_invalid_request_is_rejected_before_storage(self):
        invalid = dict(self.payload, blanketsOnHand=True)
        self.assertEqual(self.post(invalid)["statusCode"], 400)
        deadline = datetime.fromisoformat(self.payload["neededBy"])
        invalid = dict(self.payload, receivingStartsAt=(deadline + timedelta(hours=1)).isoformat())
        self.assertEqual(self.post(invalid)["statusCode"], 400)
        self.assertEqual(self.get(self.payload["requestId"])["statusCode"], 404)

    def test_reservation_updates_all_records_and_retries_are_safe(self):
        self.assertEqual(seed_demo(request_table()), 22)
        records = request_table().scan()["Items"]
        for prefix, count in (("HUB#", 4), ("SHELTER#", 8), ("VOLUNTEER#", 10)):
            self.assertEqual(sum(item["pk"].startswith(prefix) for item in records), count)

        identifier = self.payload["requestId"]
        self.assertEqual(self.post(self.payload)["statusCode"], 201)
        reserved = self.reserve(identifier)
        self.assertEqual(reserved["statusCode"], 201)
        trip = json.loads(reserved["body"])
        self.assertEqual(trip["reservedQuantity"], 20)
        self.assertEqual(trip["status"], "reserved")
        self.assertEqual(self.record(f"TRIP#{trip['tripId']}")["trip"], trip)

        retry = self.reserve(identifier)
        self.assertEqual(retry["statusCode"], 200)
        self.assertEqual(json.loads(retry["body"]), trip)
        self.assertEqual(self.reserve(identifier, hub="hub-c")["statusCode"], 409)
        self.assertEqual(seed_demo(request_table()), 0)
        stock = self.record("HUB#hub-b", "STOCK")
        self.assertEqual((stock["available"], stock["reserved"]), (4, 20))
        volunteer = self.record("VOLUNTEER#volunteer-a")
        self.assertEqual((volunteer["availability"], volunteer["activeTripId"]), ("busy", trip["tripId"]))
        request = json.loads(self.get(identifier)["body"])
        self.assertEqual((request["status"], request["version"], request["tripId"]),
                         ("assigned", 2, trip["tripId"]))
        self.assertEqual(json.loads(self.post(self.payload)["body"]), request)

    def test_rejected_reservation_leaves_every_record_untouched(self):
        seed_demo(request_table())
        identifier = self.payload["requestId"]
        self.assertEqual(self.post(self.payload)["statusCode"], 201)
        for hub, volunteer in (
            ("hub-a", "volunteer-a"),
            ("hub-b", "volunteer-c"),
            ("hub-b", "volunteer-d"),
            ("hub-b", "missing-volunteer"),
            ("missing-hub", "volunteer-a"),
        ):
            with self.subTest(hub=hub, volunteer=volunteer):
                self.assertEqual(self.reserve(identifier, hub, volunteer)["statusCode"], 409)

        stock = self.record("HUB#hub-b", "STOCK")
        self.assertEqual((stock["available"], stock["reserved"]), (24, 0))
        self.assertEqual(self.record("VOLUNTEER#volunteer-a")["availability"], "available")
        saved = self.record(f"REQUEST#{identifier}")["request"]
        self.assertEqual((saved["status"], saved["version"]), ("pending_dispatch", 1))
        self.assertEqual(request_table().scan(Select="COUNT")["Count"], 23)

    def test_other_requests_cannot_reuse_reserved_stock_or_a_busy_volunteer(self):
        seed_demo(request_table())
        self.assertEqual(self.post(self.payload)["statusCode"], 201)
        self.assertEqual(self.reserve(self.payload["requestId"])["statusCode"], 201)

        other = dict(self.payload, requestId=str(uuid4()), shelterId="shelter-b")
        self.assertEqual(self.post(other)["statusCode"], 201)
        self.assertEqual(self.reserve(other["requestId"], "hub-b", "volunteer-b")["statusCode"], 409)
        self.assertEqual(self.reserve(other["requestId"], "hub-c", "volunteer-a")["statusCode"], 409)
        self.assertEqual(self.reserve(other["requestId"], "hub-c", "volunteer-b")["statusCode"], 201)
        self.assertEqual(self.record("HUB#hub-b", "STOCK")["reserved"], 20)

    def test_reservation_retry_after_a_simultaneous_submission(self):
        seed_demo(request_table())
        identifier = self.payload["requestId"]
        self.assertEqual(self.post(self.payload)["statusCode"], 201)

        client = request_table().meta.client
        transact = client.transact_write_items
        competing = []

        def interleave(**kwargs):
            with patch.object(client, "transact_write_items", transact):
                competing.append(self.reserve(identifier))
            return transact(**kwargs)

        with patch.object(client, "transact_write_items", side_effect=interleave):
            retry = self.reserve(identifier)

        self.assertEqual(competing[0]["statusCode"], 201)
        self.assertEqual(retry["statusCode"], 200)
        self.assertEqual(json.loads(retry["body"]), json.loads(competing[0]["body"]))
        stock = self.record("HUB#hub-b", "STOCK")
        self.assertEqual((stock["available"], stock["reserved"]), (4, 20))
        self.assertEqual(request_table().scan(Select="COUNT")["Count"], 24)

    def test_request_must_exist_and_have_a_shortage(self):
        identifier = self.payload["requestId"]
        self.assertEqual(self.reserve(identifier)["statusCode"], 404)
        self.assertEqual(self.post(dict(self.payload, blanketsNeeded=5))["statusCode"], 201)
        self.assertEqual(self.reserve(identifier)["statusCode"], 409)

    def test_dispatch_rejects_expired_requests_and_ones_missing_the_receiving_window(self):
        seed_demo(request_table())
        now = datetime.now(timezone.utc)
        for deadline, start, end in (
            (now - timedelta(hours=1), now - timedelta(hours=2), now - timedelta(minutes=30)),
            (now + timedelta(minutes=9), now, now + timedelta(hours=1)),
            (now + timedelta(hours=1), now, now + timedelta(minutes=9)),
        ):
            with self.subTest(deadline=deadline, end=end):
                payload = dict(
                    self.payload, requestId=str(uuid4()), incomingDeliveries=[],
                    blanketsNeeded=20, blanketsOnHand=0,
                    neededBy=deadline.isoformat(), receivingStartsAt=start.isoformat(),
                    receivingEndsAt=end.isoformat(),
                )
                self.assertEqual(self.post(payload)["statusCode"], 201)
                reply = self.reserve(payload["requestId"])
                self.assertEqual(reply["statusCode"], 409, reply)
                self.assertIn("receiving window and deadline", reply["body"])
        stock = self.record("HUB#hub-b", "STOCK")
        self.assertEqual((stock["available"], stock["reserved"]), (24, 0))
        self.assertEqual(self.record("VOLUNTEER#volunteer-a")["availability"], "available")

        # The selected volunteer's route takes 10 minutes in total. Arriving
        # before the window opens is feasible when they can wait for it.
        payload = dict(
            self.payload, requestId=str(uuid4()), incomingDeliveries=[],
            blanketsNeeded=20, blanketsOnHand=0,
            neededBy=(now + timedelta(minutes=30)).isoformat(),
            receivingStartsAt=(now + timedelta(minutes=20)).isoformat(),
            receivingEndsAt=(now + timedelta(minutes=25)).isoformat(),
        )
        self.assertEqual(self.post(payload)["statusCode"], 201)
        self.assertEqual(self.reserve(payload["requestId"])["statusCode"], 201)

    def test_demo_travel_times_cover_every_location(self):
        matrix = travel_times()
        self.assertEqual(len(matrix), 22)
        for source, row in matrix.items():
            self.assertEqual(row.keys(), matrix.keys())
            self.assertEqual(row[source], 0)
            for target, minutes in row.items():
                self.assertEqual(minutes, matrix[target][source])
        self.assertLess(matrix["hub-a"]["shelter-a"], matrix["hub-b"]["shelter-a"])

    def test_complete_trip_conserves_stock_and_replays_each_movement(self):
        seed_demo(request_table())
        trip_id = self.new_trip(self.payload)
        self.assertEqual(self.move(trip_id, "dropoffs", 1)["statusCode"], 409)
        movements = [("pickup", 21), ("dropoffs", 9), ("dropoffs", 11), ("hub-check-in", 1)]
        replies = []
        for action, quantity in movements:
            operation_id = str(uuid4())
            reply = self.move(trip_id, action, quantity, operation_id)
            self.assertEqual(reply["statusCode"], 200, reply)
            replies.append((action, quantity, operation_id, reply))

        for action, quantity, operation_id, reply in replies:
            self.assertEqual(self.move(trip_id, action, quantity, operation_id), reply)
        action, quantity, operation_id, _ = replies[1]
        self.assertEqual(self.move(trip_id, action, quantity + 1, operation_id)["statusCode"], 409)
        self.assertEqual(self.move(trip_id, "hub-check-in", 1)["statusCode"], 409)

        trip_response = handler({
            "routeKey": "GET /trips/{tripId}", "pathParameters": {"tripId": trip_id},
        }, None)
        self.assertEqual(trip_response, replies[-1][-1])
        trip = json.loads(trip_response["body"])
        self.assertEqual((trip["status"], trip["deliveredQuantity"], trip["returnedQuantity"],
                          trip["onBoardQuantity"]), ("completed", 20, 1, 0))
        stock = self.record("HUB#hub-b", "STOCK")
        self.assertEqual((stock["available"], stock["reserved"]), (4, 0))
        request = json.loads(self.get(self.payload["requestId"])["body"])
        self.assertEqual((request["status"], request["shortage"], request["blanketsDelivered"]),
                         ("delivered", 0, 20))

    def test_invalid_counts_do_not_move_stock_and_partial_delivery_stays_visible(self):
        seed_demo(request_table())
        trip_id = self.new_trip(self.payload)
        self.assertEqual(self.move(trip_id, "pickup", 22)["statusCode"], 409)
        hub = self.record("HUB#hub-b", "STOCK")
        self.assertEqual((hub["available"], hub["reserved"]), (4, 20))
        self.assertEqual(self.move(trip_id, "pickup", 18)["statusCode"], 200)
        self.assertEqual(self.move(trip_id, "dropoffs", 19)["statusCode"], 409)
        self.assertEqual(self.move(trip_id, "dropoffs", 15)["statusCode"], 200)
        self.assertEqual(self.move(trip_id, "hub-check-in", 2)["statusCode"], 409)
        self.assertEqual(self.record(f"TRIP#{trip_id}")["trip"]["onBoardQuantity"], 3)
        self.assertEqual(self.move(trip_id, "hub-check-in", 3)["statusCode"], 200)
        hub = self.record("HUB#hub-b", "STOCK")
        self.assertEqual((hub["available"], hub["reserved"]), (9, 0))
        saved = json.loads(self.get(self.payload["requestId"])["body"])
        self.assertEqual((saved["status"], saved["shortage"]), ("delivery_incomplete", 5))

    def test_pickup_rechecks_capacity_and_current_stock(self):
        seed_demo(request_table())
        trip_id = self.new_trip(self.payload)
        table = request_table()
        table.update_item(
            Key={"pk": "VOLUNTEER#volunteer-a", "sk": "METADATA"},
            UpdateExpression="SET #capacity = :capacity",
            ExpressionAttributeNames={"#capacity": "capacity"},
            ExpressionAttributeValues={":capacity": 20},
        )
        self.assertEqual(self.move(trip_id, "pickup", 21)["statusCode"], 409)
        table.update_item(
            Key={"pk": "VOLUNTEER#volunteer-a", "sk": "METADATA"},
            UpdateExpression="SET #capacity = :capacity",
            ExpressionAttributeNames={"#capacity": "capacity"},
            ExpressionAttributeValues={":capacity": 30},
        )
        table.update_item(
            Key={"pk": "HUB#hub-b", "sk": "STOCK"},
            UpdateExpression="SET #available = :zero",
            ExpressionAttributeNames={"#available": "available"},
            ExpressionAttributeValues={":zero": 0},
        )
        self.assertEqual(self.move(trip_id, "pickup", 21)["statusCode"], 409)
        self.assertEqual(self.move(trip_id, "pickup", 20)["statusCode"], 200)
        self.assertEqual(self.record("HUB#hub-b", "STOCK")["reserved"], 0)

    def test_pickup_releases_reservations_when_shortage_falls(self):
        seed_demo(request_table())
        trip_id = self.new_trip(self.payload)
        identifier = self.payload["requestId"]
        request_table().update_item(
            Key={"pk": f"REQUEST#{identifier}", "sk": "METADATA"},
            UpdateExpression="SET #request.shortage = :new, #request.#version = :version",
            ExpressionAttributeNames={"#request": "request", "#version": "version"},
            ExpressionAttributeValues={":new": 5, ":version": 3},
        )
        self.assertEqual(self.move(trip_id, "pickup", 20)["statusCode"], 409)
        self.assertEqual(self.move(trip_id, "pickup", 5)["statusCode"], 200)
        stock = self.record("HUB#hub-b", "STOCK")
        self.assertEqual((stock["available"], stock["reserved"]), (19, 0))

    def test_simultaneous_pickup_submissions_move_stock_once(self):
        seed_demo(request_table())
        trip_id = self.new_trip(self.payload)
        operation_id = str(uuid4())
        client = request_table().meta.client
        transact = client.transact_write_items
        competing = []

        def interleave(**kwargs):
            with patch.object(client, "transact_write_items", transact):
                competing.append(self.move(trip_id, "pickup", 21, operation_id))
            return transact(**kwargs)

        with patch.object(client, "transact_write_items", side_effect=interleave):
            retry = self.move(trip_id, "pickup", 21, operation_id)
        self.assertEqual(retry["statusCode"], 200)
        self.assertEqual(retry, competing[0])
        stock = self.record("HUB#hub-b", "STOCK")
        self.assertEqual((stock["available"], stock["reserved"]), (3, 0))

    def test_second_check_in_starts_cooldown_and_blocks_the_next_reservation(self):
        seed_demo(request_table())
        for hub in ("hub-b", "hub-d"):
            trip_id = self.new_trip(dict(self.payload, requestId=str(uuid4())), hub)
            self.assertEqual(self.move(trip_id, "pickup", 20)["statusCode"], 200)
            self.assertEqual(self.move(trip_id, "dropoffs", 20)["statusCode"], 200)
            self.assertEqual(self.move(trip_id, "hub-check-in", 0)["statusCode"], 200)
        volunteer = self.record("VOLUNTEER#volunteer-a")
        self.assertNotIn("activeTripId", volunteer)
        self.assertEqual(volunteer["consecutiveTrips"], 0)
        remaining = volunteer["cooldownUntil"] - int(datetime.now(timezone.utc).timestamp())
        self.assertGreaterEqual(remaining, 895)
        self.assertLessEqual(remaining, 900)
        self.assertEqual(self.post(self.payload)["statusCode"], 201)
        self.assertEqual(self.reserve(self.payload["requestId"], "hub-c")["statusCode"], 409)

    def revise(self, identifier, needed, **fields):
        current = json.loads(self.get(identifier)["body"])
        payload = {"blanketsNeeded": needed, "expectedVersion": current["version"], **fields}
        return handler({
            "routeKey": "PATCH /requests/{requestId}", "pathParameters": {"requestId": identifier},
            "body": json.dumps(payload),
        }, None)

    def patch_request(self, identifier, **fields):
        current = json.loads(self.get(identifier)["body"])
        return handler({
            "routeKey": "PATCH /requests/{requestId}", "pathParameters": {"requestId": identifier},
            "body": json.dumps({"expectedVersion": current["version"], **fields}),
        }, None)

    def test_partial_edits_recalculate_shortage_and_validate_all_fields(self):
        identifier = self.payload["requestId"]
        self.assertEqual(self.post(self.payload)["statusCode"], 201)
        edited = self.patch_request(identifier, blanketsOnHand=10)
        self.assertEqual(edited["statusCode"], 200)
        self.assertEqual(json.loads(edited["body"])["shortage"], 18)
        self.assertEqual(json.loads(edited["body"])["blanketsOnHand"], 10)

        new_deadline = datetime.fromisoformat(self.payload["neededBy"]) + timedelta(hours=1)
        updated = self.patch_request(
            identifier, neededBy=new_deadline.isoformat(),
            receivingEndsAt=(new_deadline + timedelta(minutes=10)).isoformat(),
            receivingStartsAt=(new_deadline - timedelta(minutes=10)).isoformat(),
            incomingDeliveries=[
                {"quantity": 9, "expectedAt": new_deadline.isoformat()},
                {"quantity": 15, "expectedAt": (new_deadline + timedelta(seconds=1)).isoformat()},
            ],
        )
        self.assertEqual(updated["statusCode"], 200, updated)
        saved = json.loads(updated["body"])
        self.assertEqual((saved["blanketsOnHand"], saved["shortage"]), (10, 21))
        self.assertEqual(saved["neededBy"], new_deadline.isoformat())
        self.assertEqual(saved["receivingEndsAt"], (new_deadline + timedelta(minutes=10)).isoformat())
        self.assertEqual(saved["receivingStartsAt"], (new_deadline - timedelta(minutes=10)).isoformat())

        for invalid in (
            {"blanketsOnHand": True},
            {"incomingDeliveries": [{"quantity": -1, "expectedAt": new_deadline.isoformat()}]},
            {"receivingStartsAt": (new_deadline + timedelta(days=1)).isoformat()},
            {"status": "delivered"},
            {"blanketsNeeded": 10, "shelterId": "shelter-b"},
            {},
        ):
            with self.subTest(invalid=invalid):
                self.assertEqual(self.patch_request(identifier, **invalid)["statusCode"], 400)
        self.assertEqual(json.loads(self.get(identifier)["body"]), saved)

    def test_cancel_before_pickup_releases_stock_and_volunteer_once(self):
        seed_demo(request_table())
        identifier = self.payload["requestId"]
        trip_id = self.new_trip(self.payload)
        cancelled = self.revise(identifier, 0, expectedVersion=2)
        self.assertEqual(cancelled["statusCode"], 200, cancelled)
        request = json.loads(cancelled["body"])
        self.assertEqual((request["status"], request["shortage"], request["tripId"], request["version"]),
                         ("cancelled", 0, trip_id, 3))
        self.assertEqual(self.revise(identifier, 0, expectedVersion=2), cancelled)
        self.assertEqual(self.record(f"TRIP#{trip_id}")["trip"]["status"], "cancelled")
        stock = self.record("HUB#hub-b", "STOCK")
        self.assertEqual((stock["available"], stock["reserved"]), (24, 0))
        volunteer = self.record("VOLUNTEER#volunteer-a")
        self.assertEqual((volunteer["availability"], volunteer["consecutiveTrips"]), ("available", 0))
        self.assertNotIn("activeTripId", volunteer)
        self.assertEqual(self.move(trip_id, "pickup", 20)["statusCode"], 409)
        self.assertEqual(self.reserve(identifier)["statusCode"], 409)

    def test_covered_reservation_can_be_dispatched_again_if_shortage_returns(self):
        seed_demo(request_table())
        identifier = self.payload["requestId"]
        trip_id = self.new_trip(self.payload)
        covered = json.loads(self.patch_request(identifier, blanketsOnHand=40)["body"])
        self.assertEqual((covered["status"], covered["shortage"]), ("no_shortage", 0))
        self.assertEqual(self.record(f"TRIP#{trip_id}")["trip"]["status"], "cancelled")
        reopened = json.loads(self.patch_request(identifier, blanketsOnHand=8)["body"])
        self.assertEqual((reopened["status"], reopened["shortage"]), ("pending_dispatch", 20))
        second = self.reserve(identifier)
        self.assertEqual(second["statusCode"], 201, second)
        self.assertNotEqual(json.loads(second["body"])["tripId"], trip_id)

    def test_cancel_on_road_stays_cancelled_when_stock_is_returned(self):
        seed_demo(request_table())
        identifier = self.payload["requestId"]
        trip_id = self.new_trip(self.payload)
        self.assertEqual(self.move(trip_id, "pickup", 20)["statusCode"], 200)
        cancelled = self.revise(identifier, 0)
        self.assertEqual(cancelled["statusCode"], 200, cancelled)
        self.assertEqual(json.loads(cancelled["body"])["status"], "cancelled")
        self.assertEqual(self.record("HUB#hub-b", "STOCK")["available"], 4)
        self.assertEqual(self.record("VOLUNTEER#volunteer-a")["availability"], "busy")
        self.assertEqual(self.move(trip_id, "dropoffs", 1)["statusCode"], 409)
        self.assertEqual(self.move(trip_id, "hub-check-in", 20)["statusCode"], 200)
        saved = json.loads(self.get(identifier)["body"])
        self.assertEqual(saved["status"], "cancelled")
        self.assertEqual(saved.get("blanketsDelivered", 0), 0)
        self.assertEqual(self.record("HUB#hub-b", "STOCK")["available"], 24)
        self.assertEqual(self.record("VOLUNTEER#volunteer-a")["availability"], "available")

    def offer(self, trip_id, payload):
        return handler({
            "routeKey": "POST /trips/{tripId}/offers", "pathParameters": {"tripId": trip_id},
            "body": json.dumps(payload),
        }, None)

    def decide(self, trip_id, offer_id, decision):
        return handler({
            "routeKey": f"POST /trips/{{tripId}}/offers/{{offerId}}/{decision}",
            "pathParameters": {"tripId": trip_id, "offerId": offer_id},
        }, None)

    def detour_scenario(self, *, requeue=True, target_shelter="shelter-b"):
        seed_demo(request_table())
        source = dict(self.payload, blanketsNeeded=30, blanketsOnHand=0, incomingDeliveries=[])
        target_id = str(uuid4())
        self.assertEqual(self.post(dict(source, shelterId=target_shelter, blanketsNeeded=15,
                                        requestId=target_id))["statusCode"], 201)
        trip_id = self.new_trip(source, "hub-d")
        self.assertEqual(self.move(trip_id, "pickup", 30)["statusCode"], 200)
        revised = self.revise(source["requestId"], 5)
        self.assertEqual(revised["statusCode"], 200)
        self.assertEqual(json.loads(revised["body"])["shortage"], 5)
        self.assertEqual(self.record(f"TRIP#{trip_id}")["trip"]["onBoardQuantity"], 30)
        return trip_id, {
            "offerId": str(uuid4()), "targetRequestId": target_id, "quantity": 15,
            "position": {"x": 3, "y": 2}, "requeueOnFailure": requeue,
        }

    def test_accepted_detour_delivers_to_b_and_returns_ten_to_the_hub(self):
        trip_id, payload = self.detour_scenario()
        offer_id, target_id = payload["offerId"], payload["targetRequestId"]
        created = self.offer(trip_id, payload)
        self.assertEqual(created["statusCode"], 201, created)
        self.assertEqual(self.offer(trip_id, payload)["statusCode"], 200)
        self.assertEqual(self.offer(trip_id, dict(payload, quantity=10))["statusCode"], 409)
        self.assertEqual(json.loads(self.get(target_id)["body"])["status"], "awaiting_volunteer")
        self.assertEqual(self.reserve(target_id, "hub-b", "volunteer-b")["statusCode"], 409)
        self.assertEqual(self.move(trip_id, "dropoffs", 15, offer_id=offer_id)["statusCode"], 409)
        accepted = self.decide(trip_id, offer_id, "accept")
        self.assertEqual(accepted["statusCode"], 200, accepted)
        self.assertEqual(self.decide(trip_id, offer_id, "accept"), accepted)
        self.assertEqual(self.decide(trip_id, offer_id, "decline")["statusCode"], 409)
        self.assertEqual(self.move(trip_id, "dropoffs", 5)["statusCode"], 200)
        self.assertEqual(self.move(trip_id, "hub-check-in", 25)["statusCode"], 409)
        operation = str(uuid4())
        delivered = self.move(trip_id, "dropoffs", 15, operation, offer_id)
        self.assertEqual(delivered["statusCode"], 200, delivered)
        self.assertEqual(self.move(trip_id, "dropoffs", 15, operation, offer_id), delivered)
        complete = self.move(trip_id, "hub-check-in", 10)
        self.assertEqual(complete["statusCode"], 200, complete)
        trip = json.loads(complete["body"])
        self.assertEqual((trip["deliveredQuantity"], trip["returnedQuantity"]), (20, 10))
        self.assertEqual(self.record("HUB#hub-d", "STOCK")["available"], 25)
        target = json.loads(self.get(target_id)["body"])
        self.assertEqual((target["status"], target["shortage"], target["blanketsDelivered"]),
                         ("delivered", 0, 15))

    def test_decline_releases_surplus_and_leaves_opted_out_request_on_hold(self):
        trip_id, payload = self.detour_scenario(requeue=False)
        self.assertEqual(self.offer(trip_id, payload)["statusCode"], 201)
        declined = self.decide(trip_id, payload["offerId"], "decline")
        self.assertEqual(declined["statusCode"], 200)
        self.assertEqual(self.decide(trip_id, payload["offerId"], "decline"), declined)
        target = json.loads(self.get(payload["targetRequestId"])["body"])
        self.assertEqual((target["status"], target["shortage"]), ("detour_unassigned", 15))
        self.assertEqual(self.move(trip_id, "dropoffs", 5)["statusCode"], 200)
        self.assertEqual(self.move(trip_id, "hub-check-in", 25)["statusCode"], 200)
        self.assertEqual(self.record("HUB#hub-d", "STOCK")["available"], 40)

    def test_scheduled_expiry_returns_opted_in_request_to_queue_once(self):
        trip_id, payload = self.detour_scenario()
        created = self.offer(trip_id, payload)
        self.assertEqual(created["statusCode"], 201)
        expires_at = json.loads(created["body"])["expiresAt"]
        with patch.object(detours, "now_epoch", return_value=expires_at):
            self.assertEqual(handler({"action": "expireDetourOffers"}, None), {"expired": 1})
            self.assertEqual(handler({"action": "expireDetourOffers"}, None), {"expired": 0})
            late = self.decide(trip_id, payload["offerId"], "accept")
        self.assertEqual(late["statusCode"], 409)
        self.assertEqual(json.loads(late["body"])["offer"]["status"], "expired")
        target = json.loads(self.get(payload["targetRequestId"])["body"])
        self.assertEqual((target["status"], target["shortage"], target["version"]),
                         ("pending_dispatch", 15, 3))
        self.assertEqual(self.move(trip_id, "dropoffs", 5)["statusCode"], 200)
        self.assertEqual(self.move(trip_id, "hub-check-in", 25)["statusCode"], 200)
        self.assertEqual(self.record("HUB#hub-d", "STOCK")["available"], 40)

    def test_accept_concurrent_with_expiry_has_only_one_winner(self):
        trip_id, payload = self.detour_scenario()
        created = self.offer(trip_id, payload)
        self.assertEqual(created["statusCode"], 201)
        expires_at = json.loads(created["body"])["expiresAt"]
        client = request_table().meta.client
        transact = client.transact_write_items

        def expire_before_accept_writes(**kwargs):
            with patch.object(client, "transact_write_items", transact):
                with patch.object(detours, "now_epoch", return_value=expires_at):
                    self.assertEqual(handler({"action": "expireDetourOffers"}, None), {"expired": 1})
            return transact(**kwargs)

        with patch.object(detours, "now_epoch", return_value=expires_at - 1):
            with patch.object(client, "transact_write_items", side_effect=expire_before_accept_writes):
                late = self.decide(trip_id, payload["offerId"], "accept")
        self.assertEqual(late["statusCode"], 409)
        self.assertEqual(json.loads(late["body"])["offer"]["status"], "expired")
        self.assertFalse(self.record(f"TRIP#{trip_id}")["trip"].get("detourReservedQuantity"))
        self.assertEqual(self.record(f"REQUEST#{payload['targetRequestId']}")["request"]["status"],
                         "pending_dispatch")

    def test_offer_rejects_excess_quantity_or_travel_time(self):
        trip_id, payload = self.detour_scenario(target_shelter="shelter-h")
        self.assertEqual(self.offer(trip_id, dict(payload, quantity=16))["statusCode"], 409)
        far = self.offer(trip_id, payload)
        self.assertEqual(far["statusCode"], 409)
        self.assertIn("five minutes", far["body"])
        self.assertFalse(self.record(f"TRIP#{trip_id}")["trip"].get("activeOfferId"))

    def test_bulk_revision_requires_confirmation_and_preserves_intake_retry(self):
        identifier = self.payload["requestId"]
        payload = dict(self.payload, blanketsNeeded=500, blanketsOnHand=0, incomingDeliveries=[])
        self.assertEqual(self.post(payload)["statusCode"], 201)
        rejected = self.revise(identifier, 100)
        self.assertEqual(rejected["statusCode"], 409)
        self.assertTrue(json.loads(rejected["body"])["manualReviewRequired"])
        self.assertEqual(json.loads(self.get(identifier)["body"])["shortage"], 500)
        confirmed = self.revise(identifier, 100, confirmBulkReduction=True)
        self.assertEqual(confirmed["statusCode"], 200)
        self.assertEqual(json.loads(confirmed["body"])["shortage"], 100)
        self.assertEqual(self.revise(identifier, 90, expectedVersion=1)["statusCode"], 409)
        self.assertEqual(self.post(payload), confirmed)


if __name__ == "__main__":
    unittest.main()
