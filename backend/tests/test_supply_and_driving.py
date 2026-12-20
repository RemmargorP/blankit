"""Hub refills, the main hub covering large requests, and simulated driving."""

from uuid import uuid4

from src import demo_reset, trips
from test_dispatch_rules import AUTO, DispatchRuleTests as _Rules

ASK = "POST /stock-asks"


class SupplyAndDrivingTests(_Rules):
    for _name in [n for n in dir(_Rules) if n.startswith("test_")]:
        locals()[_name] = None
    del _name

    def drain(self, hub, to):
        item = self.hub(hub)
        item["available"] = to
        self.table.put_item(Item=item)

    def answer(self, hub, ask, decision, expected=200, actor="hub-a"):
        return self.call("POST /stock-asks/{askId}/" + decision, actor, expected, {"hubId": hub}, askId=ask)

    def test_delivery_hub_is_refilled_from_the_main_hub_once(self):
        self.drain("hub-c", 30)
        ask = str(uuid4())
        self.call(ASK, "hub-c", 409, {"askId": ask, "quantity": 71})        # only 70 fit
        self.call(ASK, "shelter-a", 403, {"askId": ask, "quantity": 10})
        self.call(ASK, "hub-c", 201, {"askId": ask, "quantity": 70})
        self.call(ASK, "hub-c", 200, {"askId": ask, "quantity": 70})
        self.call(ASK, "hub-c", 409, {"askId": str(uuid4()), "quantity": 5})
        self.assertEqual(len(self.call("GET /board", "hub-a", 200)["stockAsks"]), 1)
        self.assertEqual(self.call("GET /board", "hub-b", 200)["stockAsks"], [])
        self.assertNotIn("stockAsks", self.call("GET /board", "shelter-a", 200))
        self.answer("hub-c", ask, "approve", 403, actor="hub-c")
        self.answer("hub-c", ask, "approve")
        self.answer("hub-c", ask, "approve")                                # same tap again
        self.answer("hub-c", ask, "decline", 409)
        self.assertEqual((self.hub("hub-a")["available"], self.hub("hub-c")["available"]), (430, 100))

    def test_main_hub_gets_donations_and_can_say_no(self):
        self.drain("hub-a", 60)
        self.drain("hub-b", 0)
        sub, own = str(uuid4()), str(uuid4())
        self.call(ASK, "hub-b", 201, {"askId": sub, "quantity": 100})
        self.answer("hub-b", sub, "approve", 409)                           # main only has 60
        self.call(ASK, "hub-a", 201, {"askId": own, "quantity": 440})
        self.answer("hub-a", own, "approve")
        self.assertEqual(self.hub("hub-a")["available"], 500)
        self.answer("hub-b", sub, "decline")
        self.assertEqual(self.hub("hub-b")["available"], 0)
        self.admin_call("POST /demo/reset", body={"confirm": True})
        self.assertEqual(self.call("GET /board", "hub-a", 200)["stockAsks"], [])

    def test_main_hub_covers_what_a_delivery_hub_cannot(self):
        small = self.call(AUTO, "hub-c", 201, requestId=self.submit("shelter-f", 100))["trip"]
        self.assertEqual((small["hubId"], small["volunteerId"]), ("hub-c", "volunteer-c"))
        large = self.call(AUTO, "hub-c", 201, requestId=self.submit("shelter-f", 250))["trip"]
        self.assertEqual((large["hubId"], large["volunteerId"]), ("hub-a", "volunteer-f"))

    def test_shelter_f_rings_meera_by_default(self):
        for count in (1, 30, 100):
            trip = self.call(AUTO, "hub-c", 201, requestId=self.submit("shelter-f", count))["trip"]
            self.assertEqual(trip["volunteerId"], "volunteer-c")
            demo_reset.reset(self.table)

    def test_driving_goes_halfway_then_arrives_and_starts_again(self):
        trip = self.call(AUTO, "hub-c", 201, requestId=self.submit("shelter-f", 30))["trip"]
        tid, go = trip["tripId"], "POST /trips/{tripId}/advance"
        self.call(go, "volunteer-c", 409, tripId=tid)                       # not accepted yet
        self.call("POST /trips/{tripId}/accept", "volunteer-c", 200, tripId=tid)
        self.call(go, "volunteer-a", 403, tripId=tid)

        def where():
            board = self.call("GET /board", "hub-a", 200)
            return next(v for v in board["volunteers"] if v["volunteerId"] == "volunteer-c")

        hub = self.hub("hub-c")
        start = self.volunteer("volunteer-c")
        self.call(go, "volunteer-c", 200, tripId=tid)
        middle = round((int(start["latitudeE6"]) + int(hub["latitudeE6"])) / 2)
        self.assertLessEqual(abs(where()["displayPosition"]["latitudeE6"] - middle), 60)
        self.call(go, "volunteer-c", 200, tripId=tid)
        self.assertEqual(where()["displayPosition"]["latitudeE6"], int(hub["latitudeE6"]))
        version = self.call(go, "volunteer-c", 200, tripId=tid)["version"]
        self.assertEqual(self.call(go, "volunteer-c", 200, tripId=tid)["version"], version)
        self.move("pickup", "hub-c", tid, 30)
        self.assertEqual(self.table.get_item(Key=trips.trip_key(tid))["Item"]["trip"]["legShift"], 0)
        self.assertLess(abs(where()["displayPosition"]["latitudeE6"] - int(hub["latitudeE6"])), 60)


del _Rules
