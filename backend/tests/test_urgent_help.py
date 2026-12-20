"""Nearby shelters helping an urgent delivery that is already on the road."""

from uuid import uuid4

from src import trips
from test_dispatch_rules import AUTO, DispatchRuleTests as _Rules

HELP = "POST /urgent/{tripId}/help"
COLLECT = "POST /trips/{tripId}/collect"


class UrgentHelpTests(_Rules):
    for _name in [n for n in dir(_Rules) if n.startswith("test_")]:
        locals()[_name] = None
    del _name

    def on_the_road(self, capacity=30, load=30):
        self.volunteer("volunteer-b")
        rid, trip = self.accepted(load, capacity)
        self.move("pickup", self.home("shelter-a"), trip["tripId"], load)
        return rid, trip["tripId"]

    def revise(self, rid, expected=200, **fields):
        version = self.call("GET /requests/{requestId}", "shelter-a", 200, requestId=rid)["version"]
        return self.call("PATCH /requests/{requestId}", "shelter-a", expected,
                         {**fields, "expectedVersion": version}, requestId=rid)

    def calls(self, shelter):
        return self.call("GET /surplus", shelter, 200)["urgent"]

    def promise(self, shelter, tid, count, expected=201, help_id=None):
        return self.call(HELP, shelter, expected, {"helpId": help_id or str(uuid4()), "quantity": count}, tripId=tid)

    def collect(self, tid, help_id, count, expected=200, actor="volunteer-a", operation=None):
        return self.call(COLLECT, actor, expected, {
            "operationId": operation or str(uuid4()), "helpId": help_id, "quantity": count}, tripId=tid)

    def trip(self, tid):
        return self.table.get_item(Key=trips.trip_key(tid))["Item"]["trip"]

    def requests_of(self, shelter):
        return self.call("GET /board", shelter, 200)["requests"]

    def test_full_vehicle_drops_first_then_collects_and_helper_is_restocked_first(self):
        rid, tid = self.on_the_road()
        self.revise(rid, blanketsNeeded=40)
        self.assertEqual(self.calls("shelter-b"), [])                       # not urgent yet
        self.revise(rid, urgent=True)
        self.assertEqual(self.calls("shelter-b"), [
            {"tripId": tid, "shelterId": "shelter-a", "quantity": 10, "minutes": 4}])
        self.assertEqual(self.calls("shelter-d"), [])                       # 11 minutes away
        self.assertEqual(self.calls("shelter-a"), [])
        self.call(HELP, "volunteer-a", 403, {"helpId": str(uuid4()), "quantity": 5}, tripId=tid)
        self.promise("shelter-b", tid, 11, 409)
        help_id = str(uuid4())
        self.promise("shelter-b", tid, 10, help_id=help_id)
        self.promise("shelter-b", tid, 10, 200, help_id)                    # same tap again
        self.assertEqual(self.calls("shelter-c"), [])                       # fully covered
        self.assertEqual([t["tripId"] for t in self.call("GET /board", "shelter-b", 200)["trips"]], [tid])

        self.collect(tid, help_id, 10, 409)                                 # no room yet
        self.collect(tid, help_id, 10, 403, actor="volunteer-b")
        self.move("dropoffs", "volunteer-a", tid, 30)
        self.move("hub-check-in", self.home("shelter-a"), tid, 0, expected=409)
        self.volunteer("volunteer-b", onShift=True)
        operation = str(uuid4())
        self.collect(tid, help_id, 10, operation=operation)
        self.collect(tid, help_id, 10, operation=operation)                 # retry moves nothing
        self.assertEqual((self.trip(tid)["onBoardQuantity"], self.trip(tid)["collectedQuantity"]), (10, 10))

        restock = self.requests_of("shelter-b")
        self.assertEqual(len(restock), 1)
        self.assertEqual((restock[0]["shortage"], restock[0]["restockFor"]), (10, "shelter-a"))
        self.assertEqual(restock[0]["volunteerId"], "volunteer-b")          # no hub approval needed

        self.move("dropoffs", "volunteer-a", tid, 10)
        self.assertEqual(self.trip(tid)["helps"][0]["status"], "delivered")
        self.move("hub-check-in", self.home("shelter-a"), tid, 0)
        done = self.call("GET /requests/{requestId}", "shelter-a", 200, requestId=rid)
        self.assertEqual((done["status"], done["blanketsDelivered"], done["shortage"]), ("delivered", 40, 0))

    def test_with_room_the_driver_collects_first_and_drops_once(self):
        rid, tid = self.on_the_road(capacity=60)
        self.revise(rid, blanketsNeeded=45, urgent=True)
        first, second = str(uuid4()), str(uuid4())
        self.promise("shelter-b", tid, 5, help_id=first)
        self.assertEqual(self.calls("shelter-c")[0]["quantity"], 10)        # the rest is still open
        self.promise("shelter-c", tid, 10, help_id=second)
        self.collect(tid, first, 5)
        self.collect(tid, second, 4)                                        # gave fewer than promised
        self.assertEqual(self.requests_of("shelter-c")[0]["shortage"], 4)
        self.move("dropoffs", "volunteer-a", tid, 39)
        self.move("hub-check-in", self.home("shelter-a"), tid, 0)

    def test_nothing_to_give_or_no_longer_needed(self):
        rid, tid = self.on_the_road(capacity=60)
        self.revise(rid, blanketsNeeded=40, urgent=True)
        help_id = str(uuid4())
        self.promise("shelter-b", tid, 10, help_id=help_id)
        self.collect(tid, help_id, 0)
        self.assertEqual(self.requests_of("shelter-b"), [])
        self.assertEqual(self.calls("shelter-b")[0]["quantity"], 10)        # asks again
        self.promise("shelter-b", tid, 10)
        self.revise(rid, blanketsNeeded=25)
        self.assertEqual(self.trip(tid)["helps"][-1]["status"], "cancelled")
        self.move("dropoffs", "volunteer-a", tid, 25)
        self.move("hub-check-in", self.home("shelter-a"), tid, 5)

    def test_cancelling_releases_the_helper(self):
        rid, tid = self.on_the_road(capacity=60)
        self.revise(rid, blanketsNeeded=40, urgent=True)
        self.promise("shelter-b", tid, 10)
        self.revise(rid, blanketsNeeded=0)
        self.assertEqual(self.calls("shelter-b"), [])
        self.move("hub-check-in", self.home("shelter-a"), tid, 30)

    def test_restock_goes_before_older_requests(self):
        from src import requests_api
        self.only("volunteer-a")
        old = self.submit("shelter-b", 5)
        self.assertEqual(self.invoke(AUTO, "hub-a", requestId=old)[0], 201)
        # Nobody is free for two approved requests; the restock must win the next check.
        trip = self.call("GET /board", "volunteer-a", 200)["trips"][0]["tripId"]
        older, newer = self.submit("shelter-a", 5), self.submit("shelter-b", 5)
        for rid, extra in ((older, {}), (newer, {"priority": True})):
            key = trips.request_key(rid)
            item = self.table.get_item(Key=key)["Item"]
            item["request"].update(autoDispatch=True, **extra)
            item["request"]["confirmedAt"] -= 0 if extra else 600
            self.table.put_item(Item=item)
        self.volunteer("volunteer-b", onShift=True)
        requests_api.handler({"action": "expireDetourOffers"}, None)
        self.assertEqual(self.call("GET /board", "volunteer-b", 200)["trips"][0]["requestId"], newer)
        self.assertNotEqual(trip, newer)


del _Rules
