import json
import secrets
from pathlib import Path
from uuid import uuid4

from scripts.demo_login import demo_identities
from scripts.demo_admin import provision_admin
from scripts.seed_demo import seed_demo
from src import browser_auth, demo_reset, requests_api, trips
from test_browser_api_integration import BrowserApiCase


class ResetAdminTests(BrowserApiCase):
    seed = staticmethod(seed_demo)
    actor_count = 22

    def setUp(self):
        super().setUp()
        self.admin = secrets.token_urlsafe(32)
        provision_admin(self.table, self.admin)

    def admin_call(self, route, actor=None, body=None, expected=200, **params):
        headers = {"Authorization": "Bearer " + self.admin}
        if actor is not None:
            headers["X-Act-As"] = actor
        auth = browser_auth.handler({"headers": headers}, None)
        if not auth["isAuthorized"]:
            self.assertEqual(expected, 401)
            return
        result = requests_api.handler({"routeKey": route, "pathParameters": params,
            "body": json.dumps(body), "requestContext": {"authorizer": {"lambda": auth["context"]}}}, None)
        self.assertEqual(result["statusCode"], expected, result["body"])
        return json.loads(result["body"])

    def test_all_roles_and_invalid_admin_targets(self):
        default = self.admin_call("GET /board")
        self.assertEqual(default["actor"], {"role": "hub", "entityId": "hub-a", "admin": True})
        for role, ids in demo_identities().items():
            for identity in ids:
                board = self.admin_call("GET /board", f"{role}/{identity}")
                self.assertEqual(board["actor"], {"role": role, "entityId": identity, "admin": True})
        self.admin_call("GET /board", "boss/hub-a", expected=401)
        self.admin_call("GET /board", "hub/missing", expected=403)
        ordinary = browser_auth.handler({"headers": {"Authorization": "Bearer " + self.codes["volunteer-a"],
                                                        "X-Act-As": "hub/hub-a"}}, None)
        self.assertEqual(ordinary["context"], {"role": "volunteer", "entityId": "volunteer-a"})

    def test_reset_after_delivery_restores_catalog_and_codes(self):
        source = self.new_request("shelter-a", 30)
        rid = source["requestId"]
        self.admin_call("POST /requests", "shelter/shelter-a", source, 201)
        trip = self.admin_call("POST /requests/{requestId}/dispatch", "shelter/shelter-a",
            {"hubId": "hub-a", "volunteerId": "volunteer-a"}, 201, requestId=rid)
        tid = trip["tripId"]
        self.admin_call("POST /trips/{tripId}/pickup", "hub/hub-a",
            {"quantity": 30, "operationId": str(uuid4())}, tripId=tid)
        self.admin_call("POST /trips/{tripId}/hub-check-in", "volunteer/volunteer-a",
            {"quantity": 30, "operationId": str(uuid4())}, 403, tripId=tid)
        self.admin_call("POST /trips/{tripId}/dropoffs", "volunteer/volunteer-a",
            {"quantity": 30, "operationId": str(uuid4())}, tripId=tid)
        self.admin_call("POST /trips/{tripId}/hub-check-in", "hub/hub-a",
            {"quantity": 0, "operationId": str(uuid4())}, tripId=tid)
        self.admin_call("POST /central/stock", "hub/hub-a",
            {"action": "transfer", "quantity": 10, "destinationHubId": "hub-b", "operationId": str(uuid4())}, 201)
        self.admin_call("PATCH /volunteers/me/shift", "volunteer/volunteer-a", {"onShift": False})
        before = self.table.scan()["Items"]
        result = self.admin_call("POST /demo/reset", "volunteer/volunteer-j", {"confirm": True})
        self.assertEqual(result["recordsRestored"], 22)
        self.assertGreater(result["recordsCleared"], 0)
        board = self.admin_call("GET /board")
        self.assertEqual([h["available"] for h in board["hubs"]], [500,100,100,100])
        self.assertEqual(board["requests"], [])
        self.assertEqual(board["trips"], [])
        self.assertEqual(board["offers"], [])
        after = self.table.scan()["Items"]
        self.assertEqual([x for x in before if x["pk"].startswith("LOGIN")],
                         [x for x in after if x["pk"].startswith("LOGIN")])
        fixture = json.loads(demo_reset.CATALOG.read_text())
        self.assertEqual(demo_reset.CATALOG.read_bytes(), Path("demo/fixtures.json").read_bytes())
        now = trips.now_epoch()
        for record in demo_reset.starting_records(fixture, now):
            actual = self.table.get_item(Key={"pk": record["pk"], "sk": record["sk"]})["Item"]
            if "cooldownUntil" in record and record["cooldownUntil"]:
                self.assertLessEqual(abs(actual["cooldownUntil"]-record["cooldownUntil"]), 2)
                record["cooldownUntil"] = actual["cooldownUntil"]
            self.assertEqual(record, actual)
        for identity in self.codes:
            self.call("GET /board", identity, 200)
        self.call("POST /demo/reset", "hub-a", 200, {"confirm": True})

    def test_reset_guards_and_interrupted_reset_recovery(self):
        for identity in ("hub-b","shelter-a","volunteer-a"):
            self.call("POST /demo/reset", identity, 403, {"confirm": True})
        self.call("POST /demo/reset", "hub-a", 400, {"confirm": False})
        self.table.put_item(Item=demo_reset.PENDING)
        self.call("GET /board", "hub-a", 409)
        self.admin_call("POST /demo/reset", body={"confirm": True})
        self.call("GET /board", "hub-a", 200)
        self.assertNotIn("Item", self.table.get_item(Key=demo_reset.PENDING))
