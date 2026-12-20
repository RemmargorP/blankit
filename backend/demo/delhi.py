"""Generate repeatable Delhi demo nodes. Grid units are 250 metres east/north."""
import json
import math
import random
from pathlib import Path

CENTER = (28.681, 77.204)
# Synthetic sites around Kamla Nagar. Central hub also serves shelters.
HUBS = [(10, 10), (5, 13), (14, 14), (12, 5)]
SHELTERS = [(9, 9), (10, 12), (3, 12), (5, 16), (7, 14), (16, 14), (11, 3), (15, 5)]
PROFILES = [
    ("Asha", 100, 0, 0, 0), ("Kabir", 100, 1, 1, 0),
    ("Meera", 200, 0, 0, 0), ("Ravi", 120, 2, 0, 12),
    ("Dev", 40, 0, 0, 0), ("Zoya", 300, 0, 0, 0),
]


def site(point):
    x, y = point
    lat = CENTER[0] + (y - 10) * .25 / 111.195
    lon = CENTER[1] + (x - 10) * .25 / (111.195 * math.cos(math.radians(CENTER[0])))
    return dict(location=dict(x=x, y=y), latitudeE6=round(lat * 1e6), longitudeE6=round(lon * 1e6))


def make_demo(seed=20261220):
    rng = random.Random(seed)
    hubs = [dict(hubId="hub-" + chr(97+i), name=name, hubType="central" if i == 0 else "subhub",
                 network="delhi-v1", available=500 if i == 0 else 100,
                 maxStock=500 if i == 0 else 100, **site(point))
            for i, (point, name) in enumerate(zip(HUBS, ["Kamla Nagar", "Northwest desk", "Northeast desk", "South desk"]))]
    shelters = []
    for i, point in enumerate(SHELTERS):
        nearest = min(range(4), key=lambda k: math.dist(point, HUBS[k]))
        shelters.append(dict(shelterId="shelter-" + chr(97+i), name="Shelter " + chr(65+i),
                             serviceHubId=hubs[nearest]["hubId"], opensAt="00:00", closesAt="23:59", **site(point)))
    used = set(HUBS + SHELTERS)
    volunteers = []
    for i in range(10):
        profile = PROFILES[i] if i < 6 else rng.choice(PROFILES)
        name, capacity, daily, pair, rest = profile
        hub = HUBS[i % 4]
        points = [(hub[0]+dx, hub[1]+dy) for dx in range(-2,3) for dy in range(-2,3)]
        point = rng.choice([p for p in points if p not in used and math.dist(p,(10,10)) <= 8.8])
        used.add(point)
        volunteers.append(dict(volunteerId="volunteer-"+chr(97+i), name=name if i < 6 else ["Ira","Aman","Neha","Arjun"][i-6],
                               profile=name, capacity=capacity, availability="available", tripsToday=daily,
                               consecutiveTrips=pair, cooldownMinutesLeft=rest, **site(point)))
    return dict(city="Delhi", scenarioSeed=seed, travelMinutesPerGridUnit=1, hubs=hubs, shelters=shelters, volunteers=volunteers)


if __name__ == "__main__":
    print(json.dumps(make_demo(), indent=2))
