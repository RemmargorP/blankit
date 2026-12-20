import math
from itertools import combinations
from uuid import uuid4

from demo.delhi import make_demo
from scripts.seed_demo import seed_demo
from test_browser_api_integration import BrowserApiCase


class DelhiNetworkTests(BrowserApiCase):
    seed = staticmethod(seed_demo)
    actor_count = 22

    def test_locations_and_frontend_profiles(self):
        for seed in range(24):
            network = make_demo(seed)
            nodes = network["hubs"] + network["shelters"] + network["volunteers"]
            self.assertEqual(len({(p["latitudeE6"], p["longitudeE6"]) for p in nodes}), 22)
            for a, b in combinations(nodes, 2):
                rad = math.pi / 180_000_000
                dy = (a["latitudeE6"] - b["latitudeE6"]) * rad
                dx = (a["longitudeE6"] - b["longitudeE6"]) * rad
                h = math.sin(dy/2)**2 + math.cos(a["latitudeE6"]*rad)*math.cos(b["latitudeE6"]*rad)*math.sin(dx/2)**2
                self.assertLessEqual(12742 * math.asin(math.sqrt(h)), 5)
            self.assertEqual([p["capacity"] for p in network["volunteers"][:6]], [100,100,200,120,40,300])
            self.assertEqual(len({s["serviceHubId"] for s in network["shelters"]}), 4)
        self.assertEqual(seed_demo(self.table), 0)

    def test_central_stock_and_retry(self):
        def post(actor, payload, status):
            self.call("POST /central/stock", actor, status, payload)
        payload = dict(action="receive", quantity=20, operationId=str(uuid4()))
        post("hub-b", payload, 403)
        post("hub-a", payload, 201)
        post("hub-a", payload, 200)
        transfer = dict(action="transfer", destinationHubId="hub-b", quantity=50, operationId=str(uuid4()))
        post("hub-a", transfer, 201)
        post("hub-a", transfer, 200)
        post("hub-a", dict(transfer, quantity=51), 409)
        post("hub-a", dict(transfer, operationId=str(uuid4()), quantity=471), 409)
        board = self.call("GET /board", "hub-a", 200)
        self.assertEqual(board["hubOverview"]["hub-a"]["available"], 470)
        self.assertEqual(board["hubOverview"]["hub-b"]["available"], 150)
        self.assertNotIn("hubOverview", self.call("GET /board", "hub-b", 200))

    def test_dispatch_zone_and_dynamic_marker(self):
        payload = self.new_request("shelter-c", 30)
        rid = payload["requestId"]
        self.call("POST /requests", "shelter-c", 201, payload)
        self.call("POST /requests/{requestId}/dispatch", "shelter-c", 409,
                  dict(hubId="hub-a", volunteerId="volunteer-a"), requestId=rid)
        result = self.call("POST /requests/{requestId}/auto-dispatch", "shelter-c", 201, requestId=rid)
        self.assertEqual(len(result["candidates"]), 10)
        trip = result["trip"]
        self.assertEqual(trip["hubId"], "hub-b")
        driver, tid = trip["volunteerId"], trip["tripId"]
        self.call("POST /trips/{tripId}/accept", driver, 200, tripId=tid)
        for action, actor, count, group, id_field, expected_id in [
                ("pickup","hub-b",30,"hubs","hubId","hub-b"),
                ("dropoffs",driver,30,"shelters","shelterId","shelter-c"),
                ("hub-check-in","hub-b",0,"hubs","hubId","hub-b")]:
            self.move(action, actor, tid, count)
            board = self.call("GET /board", "hub-a", 200)
            loc = next(p for p in board[group] if p[id_field] == expected_id)
            volunteer = next(p for p in board["volunteers"] if p["volunteerId"] == driver)
            self.assertEqual((loc["latitudeE6"],loc["longitudeE6"]), (volunteer["latitudeE6"],volunteer["longitudeE6"]))
