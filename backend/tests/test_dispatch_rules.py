"""Driver ranking, ending a rest, growing a held load, hub approval and lock-free reads."""



from scripts.seed_demo import seed_demo
from src import demo_reset, trips
from test_demo_reset_admin import ResetAdminTests as _ResetAdminTests

AUTO = "POST /requests/{requestId}/auto-dispatch"


class DispatchRuleTests(_ResetAdminTests):
    seed = staticmethod(seed_demo)
    # These are covered in their own module.
    test_all_roles_and_invalid_admin_targets = None
    test_reset_after_delivery_restores_catalog_and_codes = None
    test_reset_guards_and_interrupted_reset_recovery = None

    def volunteer(self, identifier, **changes):
        item = self.table.get_item(Key=trips.volunteer_key(identifier))["Item"]
        if changes:
            item.update(changes)
            self.table.put_item(Item=item)
        return item

    def only(self, *identifiers, **changes):
        """Put everybody else off shift, and the given drivers at one spot."""
        for letter in "abcdefghij":
            name = "volunteer-" + letter
            self.volunteer(name, onShift=name in identifiers, cooldownUntil=0, tripsToday=0,
                           tripsTodayDate=trips.trip_day(), location={"x": 1, "y": 1}, **changes)

    def hub(self, identifier="hub-a"):
        return self.table.get_item(Key=trips.hub_key(identifier))["Item"]

    def submit(self, shelter="shelter-a", quantity=30):
        request = self.new_request(shelter, quantity)
        self.call("POST /requests", shelter, 201, request)
        return request["requestId"]

    def home(self, shelter):
        return self.table.get_item(Key={"pk": "SHELTER#" + shelter, "sk": "METADATA"})["Item"]["serviceHubId"]

    def accepted(self, quantity, capacity):
        self.only("volunteer-a", capacity=capacity)
        rid = self.submit("shelter-a", quantity)
        trip = self.call(AUTO, "hub-a", 201, requestId=rid)["trip"]
        self.call("POST /trips/{tripId}/accept", "volunteer-a", 200, tripId=trip["tripId"])
        return rid, trip

    def raise_need(self, rid, needed):
        current = self.call("GET /requests/{requestId}", "shelter-a", 200, requestId=rid)
        return self.call("PATCH /requests/{requestId}", "shelter-a", 200,
                         {"blanketsNeeded": needed, "expectedVersion": current["version"]}, requestId=rid)

    def ranking(self):
        result = self.call(AUTO, "hub-a", 201, requestId=self.submit())
        return [c["volunteerId"] for c in result["candidates"] if c["eligible"]]

    def test_ranking_is_time_then_trips_then_capacity(self):
        self.only("volunteer-a", "volunteer-b", "volunteer-c", "volunteer-d", capacity=40)
        self.volunteer("volunteer-a", location={"x": 2, "y": 1})      # further, so last
        self.volunteer("volunteer-b", tripsToday=1, capacity=90)      # more trips
        self.volunteer("volunteer-d", capacity=80)                    # same as c, carries more
        hub = self.hub(self.home("shelter-a"))["location"]
        near = {"x": hub["x"], "y": hub["y"]}
        for letter in "bcd":
            self.volunteer("volunteer-" + letter, location=near)
        self.volunteer("volunteer-a", location={"x": hub["x"] + 1, "y": hub["y"]})
        self.assertEqual(self.ranking(), ["volunteer-d", "volunteer-c", "volunteer-b", "volunteer-a"])

    def test_resting_driver_can_choose_to_work(self):
        self.only("volunteer-a")
        self.volunteer("volunteer-a", cooldownUntil=trips.now_epoch() + 900)
        rid = self.submit()
        self.assertIsNone(self.call(AUTO, "hub-a", 200, requestId=rid)["trip"])
        for other in ("hub-a", "shelter-a"):
            self.call("POST /volunteers/me/end-rest", other, 403)
        self.assertEqual(self.call("POST /volunteers/me/end-rest", "volunteer-a", 200)["cooldownUntil"], 0)
        offer = self.call(AUTO, "hub-a", 201, requestId=self.submit())
        self.assertEqual(offer["trip"]["volunteerId"], "volunteer-a")

    def test_larger_need_before_loading_holds_more_for_the_same_driver(self):
        home = self.home("shelter-a")
        before = self.hub(home)
        rid, trip = self.accepted(30, 60)
        self.assertEqual(self.raise_need(rid, 40)["status"], "assigned")
        hub = self.hub(home)
        self.assertEqual((hub["available"], hub["reserved"]), (before["available"] - 40, 40))
        self.move("pickup", home, trip["tripId"], 40)
        hub = self.hub(home)
        self.assertEqual((hub["available"], hub["reserved"]), (before["available"] - 40, 0))

    def test_larger_need_stops_at_what_the_driver_carries(self):
        home = self.home("shelter-a")
        before = self.hub(home)
        rid, trip = self.accepted(30, 30)
        self.assertEqual(self.raise_need(rid, 40)["shortage"], 40)
        self.move("pickup", home, trip["tripId"], 40, expected=409)
        self.move("pickup", home, trip["tripId"], 30)
        self.assertEqual(self.hub(home)["available"], before["available"] - 30)
        # Raised again on the road: the load does not change.
        self.raise_need(rid, 45)
        board = self.call("GET /board", "hub-a", 200)
        self.assertEqual(board["trips"][0]["onBoardQuantity"], 30)

    def test_hub_approves_only_its_own_shelters(self):
        sub = next(f"hub-{h}" for h in "bcd")
        shelters = ["shelter-" + letter for letter in "abcdefgh"]
        own = next(s for s in shelters if self.home(s) == sub)
        other = next(s for s in shelters if self.home(s) != sub)
        rid = self.submit(other, 5)
        self.call(AUTO, sub, 403, requestId=rid)
        self.call(AUTO, "volunteer-a", 403, requestId=rid)
        self.assertIn(self.invoke(AUTO, sub, requestId=self.submit(own, 5))[0], (200, 201))
        self.assertIn(self.invoke(AUTO, "hub-a", requestId=rid)[0], (200, 201))

    def test_unapproved_request_keeps_waiting(self):
        from src import requests_api
        rid = self.submit()
        requests_api.handler({"action": "expireDetourOffers"}, None)
        request = self.call("GET /requests/{requestId}", "shelter-a", 200, requestId=rid)
        self.assertEqual(request["status"], "pending_dispatch")
        self.assertIsNone(request.get("tripId"))

    def test_reads_do_not_wait_for_the_lock_but_writes_do(self):
        self.table.put_item(Item={**demo_reset.LOCK, "owner": "someone", "leaseUntil": trips.now_epoch() + 60})
        self.call("GET /board", "hub-a", 200)
        self.call("GET /activity", "hub-a", 200)
        self.call("GET /surplus", "shelter-a", 200)
        self.call("POST /requests", "shelter-a", 409, self.new_request("shelter-a", 5))

    def test_only_the_admin_reads_all_activity(self):
        self.submit("shelter-a", 5)
        self.submit("shelter-b", 5)
        self.assertEqual(len(self.admin_call("GET /activity", "volunteer/volunteer-j")["activity"]), 2)
        self.assertEqual(self.call("GET /activity", "volunteer-j", 200)["activity"], [])
        self.assertEqual(len(self.call("GET /activity", "shelter-a", 200)["activity"]), 1)


del _ResetAdminTests
