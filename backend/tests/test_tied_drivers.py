"""Drivers who tie on distance and trips today are asked together. The first to accept gets the job."""

from src import requests_api, trips
from test_dispatch_rules import DispatchRuleTests as _DispatchRuleTests

AUTO = "POST /requests/{requestId}/auto-dispatch"
ACCEPT, DECLINE = "POST /trips/{tripId}/accept", "POST /trips/{tripId}/decline"
PAIR = ["volunteer-a", "volunteer-b"]


class TiedDriverTests(_DispatchRuleTests):
    # Only the helpers are wanted here, not the inherited tests.
    for _name in [n for n in dir(_DispatchRuleTests) if n.startswith("test_")]:
        locals()[_name] = None
    del _name

    def offer(self, *drivers, **changes):
        self.only(*(drivers or PAIR), **changes)
        self.home_hub = self.home("shelter-a")
        self.before = self.hub(self.home_hub)
        self.rid = self.submit()
        return self.call(AUTO, "hub-a", 201, requestId=self.rid)["trip"]

    def free(self, name):
        item = self.volunteer(name)
        return item["availability"] == "available" and "activeTripId" not in item

    def stock(self):
        hub = self.hub(self.home_hub)
        return self.before["available"] - hub["available"], hub["reserved"]

    def request(self):
        return self.call("GET /requests/{requestId}", "shelter-a", 200, requestId=self.rid)

    def test_a_draw_asks_both_and_holds_the_stock_once(self):
        trip = self.offer()
        self.assertEqual(trip["askedVolunteerIds"], PAIR)
        self.assertEqual(self.stock(), (30, 30))
        for name in PAIR:
            board = self.call("GET /board", name, 200)
            self.assertEqual([t["tripId"] for t in board["trips"]], [trip["tripId"]])
            self.assertEqual([r["requestId"] for r in board["requests"]], [self.rid])
            self.assertFalse(self.free(name))
        self.assertEqual(self.call("GET /board", "volunteer-c", 200)["trips"], [])
        self.call(ACCEPT, "volunteer-c", 403, tripId=trip["tripId"])

    def test_second_driver_can_win_and_the_first_is_freed(self):
        trip = self.offer()
        won = self.call(ACCEPT, "volunteer-b", 200, tripId=trip["tripId"])
        self.assertEqual((won["volunteerId"], won["jobStatus"]), ("volunteer-b", "accepted"))
        self.assertTrue(self.free("volunteer-a"))
        self.assertEqual(self.request()["volunteerId"], "volunteer-b")
        self.assertEqual(self.call("GET /board", "volunteer-a", 200)["trips"], [])
        late = self.call(ACCEPT, "volunteer-a", 409, tripId=trip["tripId"])
        self.assertEqual(late, {"message": "Another driver accepted this job first"})
        self.call(DECLINE, "volunteer-a", 409, tripId=trip["tripId"])
        self.call(ACCEPT, "volunteer-b", 200, tripId=trip["tripId"])  # A repeated tap is harmless.
        self.assertEqual(self.stock(), (30, 30))
        self.call("POST /trips/{tripId}/advance", "volunteer-a", 403, {}, tripId=trip["tripId"])
        self.move("pickup", self.home_hub, trip["tripId"], 30)

    def test_one_decline_keeps_the_offer_open_for_the_other(self):
        trip = self.offer()
        left = self.call(DECLINE, "volunteer-a", 200, tripId=trip["tripId"])
        self.assertEqual((left["volunteerId"], left["jobStatus"]), ("volunteer-b", "pending"))
        self.assertTrue(self.free("volunteer-a"))
        self.assertFalse(self.free("volunteer-b"))
        self.assertEqual(self.call("GET /board", "volunteer-a", 200)["trips"], [])
        self.call(DECLINE, "volunteer-a", 200, tripId=trip["tripId"])
        self.call(ACCEPT, "volunteer-a", 409, tripId=trip["tripId"])
        self.assertEqual(self.stock(), (30, 30))
        self.assertEqual(self.call(ACCEPT, "volunteer-b", 200, tripId=trip["tripId"])["volunteerId"], "volunteer-b")

    def test_both_decline_then_the_next_driver_is_asked(self):
        self.only("volunteer-a", "volunteer-b", "volunteer-c")
        self.home_hub = self.home("shelter-a")
        self.before = self.hub(self.home_hub)
        self.volunteer("volunteer-c", tripsToday=1)
        self.rid = self.submit()
        trip = self.call(AUTO, "hub-a", 201, requestId=self.rid)["trip"]
        for name in PAIR:
            self.call(DECLINE, name, 200, tripId=trip["tripId"])
        self.assertTrue(all(map(self.free, PAIR)))
        request = self.request()
        self.assertEqual((request["status"], request["volunteerId"]), ("awaiting_acceptance", "volunteer-c"))
        self.assertEqual(self.stock(), (30, 30))

    def test_no_answer_frees_both(self):
        trip = self.offer()
        item = self.table.get_item(Key=trips.trip_key(trip["tripId"]))["Item"]
        past = trips.now_epoch() - 5
        self.table.delete_item(Key=trips.dispatch_expiry_key(item["trip"]))
        item["trip"]["jobExpiresAt"] = past
        self.table.put_item(Item=item)
        self.table.put_item(Item={**trips.dispatch_expiry_key(item["trip"]), "tripId": trip["tripId"]})
        requests_api.handler({"action": "expireDetourOffers"}, None)
        self.assertTrue(all(map(self.free, PAIR)))
        self.assertEqual(self.stock(), (0, 0))
        self.assertEqual(self.request()["status"], "pending_dispatch")

    def test_changing_the_request_frees_both(self):
        self.offer()
        self.raise_need(self.rid, 20)
        self.assertTrue(all(map(self.free, PAIR)))
        self.assertEqual(self.stock(), (0, 0))

    def test_more_trips_or_a_longer_drive_is_not_a_draw(self):
        self.only(*PAIR)
        self.volunteer("volunteer-b", tripsToday=1)
        self.assertEqual(self.call(AUTO, "hub-a", 201, requestId=self.submit())["trip"]["askedVolunteerIds"], ["volunteer-a"])
        self.only(*PAIR, availability="available", activeTripId="x")
        for letter in "abcdefghij":
            item = self.volunteer("volunteer-" + letter)
            del item["activeTripId"]
            self.table.put_item(Item=item)
        self.volunteer("volunteer-b", location={"x": 2, "y": 1})
        self.assertEqual(len(self.call(AUTO, "hub-a", 201, requestId=self.submit())["trip"]["askedVolunteerIds"]), 1)


del _DispatchRuleTests
