# Blankit

Blankit helps winter donation hubs, shelters and volunteers distribute blankets, handle changes in demand, and account for returned stock.

## Delhi network

The demo has **4 hubs, 8 shelters and 10 volunteers**. Kamla Nagar is the central hub and can receive donations, transfer stock to the other three hubs and serve its own shelters. Volunteers carry predefined and seed-randomized workload profiles.

- [Delhi network and map handoff](backend/DELHI_HANDOFF.md)
- [API integration, shipment workflow and AWS deployment](backend/README.md)
- [Example dashboard](backend/demo/board.example.json)
- [Delhi map rehearsal](backend/demo/delhi-map.html)

## Backend

- Authenticated, role-scoped board and request lifecycle.
- Shortage calculation, dispatch ranking, reservations, volunteer accept/decline and scheduled offer expiry.
- Detour claims for spare blankets after an unexpected shelter demand change, with atomic stock movement and idempotent retries.
- Central hub inventory receipts and transfers, and simulated volunteer positions.

AWS uses API Gateway, Lambda, DynamoDB and EventBridge in Sydney (ap-southeast-2). The live API endpoint is https://kyjrug50ne.execute-api.ap-southeast-2.amazonaws.com. The app uses private actor login codes at runtime. Contact the team privately for the current codes. Run the backend tests from the backend directory with `python -m unittest discover -s tests -q`.

## Verified backend release

The Sydney CloudFormation stack is blanket-run-dev and the active table is blanket-run-dev-delhi. The release exposes 23 authorized HTTP API routes, 22 demo actor logins and one application admin login. The 4/8/10 catalog, Lambda source, scheduled expiry rule, and browser CORS have been verified against AWS.

The local backend regression suite has 44 passing cases, covering role-based access, request lifecycle, automatically ranked dispatch, concurrent retries, detours, inventory conservation, and Delhi central stock and geographic markers. Request the current private login handoff from the team for live access.

Use main or Blankit-Backend-update2 for this release. Blankit-Backend-update1 is the historical first backend delivery.
The admin can act as any demo identity with X-Act-As. Kamla Nagar and the admin can reset the shared simulation via POST /demo/reset. See the [backend API guide](backend/README.md#demo-reset-and-administrator-login).
