# Delhi network handoff

Open [the Delhi map](demo/delhi-map.html) locally. Choose a rehearsal stage to follow an actual simulated backend run from pickup through the 30-to-5 revision, the 15-blanket detour, and the return of 10. The preview has an OpenStreetMap background and synthetic sites. A local copy is also available at /delhi-map.html when running the pulled frontend. The existing app screens still need the board adapter.

## Network and stock

Kamla Nagar (hub-a) receives donations, serves shelters A and B and can replenish the other hubs. Northwest (hub-b) serves C, D and E. Northeast (hub-c) serves F. South (hub-d) serves G and H. The default demo holds 180 available blankets centrally and 40 per subhub. Shelter service areas are determined by nearest hub. Any eligible volunteer can serve any area.

- GET /board returns four hubs, eight shelters and ten volunteers. The central login sees all demo requests, trips and offers, plus hubOverview with available, reserved and outstanding shortage per hub.
- Use latitudeE6 / 1000000 and longitudeE6 / 1000000 to obtain map coordinates. For moving volunteers, prefer displayPosition when present. This is simulated progress toward the next stop. Pickup, drop-off and check-in persist the actual demo stop. Travel time uses the simulated grid. The maximum **straight-line** separation for the default seed is 3.76 km rounded up.
- Only the central hub can call POST /central/stock. To record a receipt, send {"action":"receive","quantity":20,"operationId":"<UUID>"}. To replenish a subhub, send {"action":"transfer","destinationHubId":"hub-b","quantity":15,"operationId":"<UUID>"}. Reuse the same ID when retrying. The transfer atomically moves available stock and rejects insufficient balance.
- Use serviceHubId on each shelter and hubType on each hub. Both automatic and manual dispatch respect the assigned delivery hub. Detour offers still use the existing surplus and added-travel rules.

## Volunteer behavior

Asha carries 30. Kabir carries 30 and starts one trip into a two-trip pair. Meera carries 60. Ravi carries 35 and starts with two trips today and 12 minutes of rest. Dev carries 8. Zoya carries 150. The four additional volunteers draw from these profiles once per seed. Locations are distributed around all four hubs. Picks, holds, declines, expiry, cooldown and inventory movements follow the dispatch rules. A board refresh keeps the same scenario.

From backend/ run the following against DynamoDB Local for a separate rehearsal. Change the table name for a new seed. The default seed is 20261220.

    python -m scripts.seed_demo --table blankit-delhi-local --scenario-seed 20261220
    python -m unittest discover -s tests -q

The Sydney deployment uses the Delhi network and its 22 actor logins. Use the Delhi [sample board](demo/board.example.json) to build the frontend adapter, and request the private current login file from the team. The deployment table is `blanket-run-dev-delhi`.

## Reset and admin UI

Use the private admin code with Authorization: Bearer and X-Act-As: role/entityId to switch views; default actor is Kamla Nagar. Require confirmation and call POST /demo/reset with {"confirm": true} to restore the shared starting scenario. Reload GET /board after success. See [the API guide](README.md#demo-reset-and-administrator-login).
