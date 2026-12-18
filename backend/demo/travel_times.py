"""Export deterministic travel times between all 25 demo locations."""

import json
from pathlib import Path


def travel_times():
    fixtures = json.loads(Path(__file__).with_name("fixtures.json").read_text(encoding="utf-8"))
    locations = {
        record[id_field]: record["location"]
        for group, id_field in (("hubs", "hubId"), ("shelters", "shelterId"), ("volunteers", "volunteerId"))
        for record in fixtures[group]
    }
    minutes_per_unit = fixtures["travelMinutesPerGridUnit"]
    return {
        source_id: {
            target_id: minutes_per_unit * (abs(source["x"] - target["x"]) + abs(source["y"] - target["y"]))
            for target_id, target in locations.items()
        }
        for source_id, source in locations.items()
    }


if __name__ == "__main__":
    print(json.dumps(travel_times(), indent=2))
