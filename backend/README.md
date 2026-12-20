# Blanket Run backend

## Delhi demo

For the current 4-hub, 8-shelter and 10-volunteer setup, see the [Delhi handoff](DELHI_HANDOFF.md). The Sydney release walkthrough below describes the earlier dataset.


API Gateway receives actions from the shelter, volunteer, and hub views. Lambda calculates shortages, ranks and offers volunteer jobs, and applies delivery and detour rules. DynamoDB stores requests, trips, stock and activity history.

## 1. Connect API Gateway, Lambda, and DynamoDB

The SAM template defines an HTTP API, a Python 3.13 request Lambda, a Lambda authorizer and an on-demand DynamoDB table.

### Browser login and dashboard

Use the development API base URL from the stack's `ApiUrl` output. Send the person's private demo code as `Authorization: Bearer <code>`, and `Content-Type: application/json` for JSON bodies. The authorizer looks up a hashed code and the backend derives the role and entity ID from that identity. Missing or invalid authorization is rejected.

The frontend can validate a typed login code by calling `GET /board`. The response includes `actor.role`, `actor.entityId`, `serverTime` (Unix milliseconds), and the `hubs`, `shelters`, `volunteers`, `requests`, `trips`, and `offers` arrays. See [an example board](demo/board.example.json). The catalogs include all 22 Delhi demo locations, and request, trip and offer details are scoped to the calling actor. IDs use the existing backend field names. Request dates use ISO 8601, and offer `expiresAt` uses Unix seconds (multiply by 1000 for a JavaScript countdown).

Use runtime login input. Keep demo codes out of the repository, frontend build variables and shared screenshots.

| Action | Authorized actor |
| --- | --- |
| Create or revise a request | That shelter |
| Manually dispatch a request | Request's shelter, selected hub or selected volunteer |
| Pickup | Assigned hub or volunteer |
| Drop-off | Assigned volunteer |
| Check in stock | Original hub |
| Create a detour offer | Target shelter |
| Accept or decline an offer | Assigned volunteer |

CORS permits the development UI at `http://localhost:5173`. Set the stack parameter `HostedFrontendOrigin` to the actual HTTPS frontend origin when available. Browser requests use only the `authorization` and `content-type` headers; include the UUID in the request body. Unrelated or unknown records return `404` on reads. Unauthorized mutations return `403`.

| Route | Behavior |
| --- | --- |
| `GET /board` | Read the role-scoped dashboard and authenticated actor. |
| `POST /requests` | Create a shelter request and calculate its current shortage. Returns `201` for creation, `200` for a retry of the original submission, and `409` if that UUID is reused with different data. |
| `GET /requests/{requestId}` | Read the stored request, shortage, status, and version. Returns `404` if the UUID is unknown. |
| `POST /requests/{requestId}/dispatch` | Reserve the full shortage using a hub and volunteer selected by the caller. See [Step 4](#step-4-demo-data-and-manual-reservation). |
| `POST /demo/reset` | Restore all 22 nodes to the starting Delhi seed, clearing simulation state. Central hub or admin only. |
| `POST /central/stock` | Record a receipt or transfer stock from Kamla Nagar to a subhub. Central hub only. |
| `POST /requests/{requestId}/auto-dispatch` | Approve a request: find an eligible hub and volunteer, hold stock and offer a job for three minutes. The serving hub, the main hub or the shelter. |
| `POST /volunteers/me/end-rest` | Volunteer ends their 15-minute rest early. |
| `POST /trips/{tripId}/advance` | Simulated driving: skip to halfway, then to the next stop. Assigned volunteer only. |
| `PATCH /requests/{requestId}` with `urgent: true` | Ask shelters within 10 minutes to share blankets with a delivery on the road. They see it in `GET /surplus` under `urgent`. |
| `POST /urgent/{tripId}/help` | A nearby shelter promises some of its own blankets (`helpId`, `quantity`). |
| `POST /trips/{tripId}/collect` | The driver collects them (`operationId`, `helpId`, `quantity`). The shelter that helped gets a priority request for the same number. |
| `POST /stock-asks` | A hub asks for more blankets (`askId`, `quantity`). |
| `POST /stock-asks/{askId}/approve` / `decline` | The main hub answers (`hubId`). Approving its own request records a donation. |
| `POST /trips/{tripId}/accept` / `decline` | Assigned volunteer accepts or declines a dispatch job. |
| `GET /surplus` | Shelter discovers available spare blankets and added minutes. |
| `POST /surplus/{tripId}/claim` | Shelter claims spare blankets and creates its request and detour offer together. |
| `POST /requests/{requestId}/confirm` | Shelter refreshes its confirmation, optionally attesting a phone call. |
| `PATCH /volunteers/me/shift` | Volunteer changes their own on/off shift status. |
| `GET /activity` | Read recent events visible to the signed-in actor. |
| `GET /trips/{tripId}` | Read the latest trip status and stock counts. |
| `POST /trips/{tripId}/pickup` | Record the actual pickup count and release the hub reservation. |
| `POST /trips/{tripId}/dropoffs` | Record a delivery to the assigned shelter. |
| `POST /trips/{tripId}/hub-check-in` | Return remaining stock to the original hub and release the volunteer. |
| `PATCH /requests/{requestId}` | Revise need, stock, incoming deliveries or receiving dates, and recalculate the shortage. |
| `POST /trips/{tripId}/offers` | Request a detour using surplus from a trip already on the road. |
| `GET /trips/{tripId}/offers/{offerId}` | Read the offer and its expiry. |
| `POST /trips/{tripId}/offers/{offerId}/accept` | Accept the detour and reserve the offered stock on board. |
| `POST /trips/{tripId}/offers/{offerId}/decline` | Decline the detour and release the offer. |

The client generates one UUID per shelter form submission and reuses it on a retry. Submit the total number of blankets needed, the number already on hand, confirmed incoming deliveries, the deadline, and the receiving window. The shortage counts deliveries expected by the deadline, including those expected exactly at the cutoff. A request enters `pending_dispatch` when there is a shortage and `no_shortage` when its need is already covered.

```json
{
  "requestId": "33648979-d79d-45e4-b0d0-16c333a82d1a",
  "shelterId": "shelter-a",
  "blanketsNeeded": 40,
  "blanketsOnHand": 8,
  "incomingDeliveries": [
    { "quantity": 12, "expectedAt": "2026-12-20T17:00:00+05:30" }
  ],
  "neededBy": "2026-12-20T18:00:00+05:30",
  "receivingStartsAt": "2026-12-20T16:00:00+05:30",
  "receivingEndsAt": "2026-12-20T18:00:00+05:30"
}
```

This example produces a shortage of 20.

## Step 4. Demo data and manual reservation

[`demo/fixtures.json`](demo/fixtures.json) defines **4 hubs, 8 shelters, and 10 volunteers**. Kamla Nagar is the central hub; all sites have simulated Delhi coordinates and service zones. Shelter opening and closing times use `Asia/Kolkata`. Each shelter request still supplies its date, deadline, and receiving window.

Run `python demo/travel_times.py` to print the simulated travel-time matrix for all 22 locations. Each grid unit adds one minute. Kamla Nagar starts with 180 available blankets and the other hubs each have 40.

To load the demo into a running DynamoDB Local instance, run `python scripts/seed_demo.py`. The script defaults to port 8000 and creates `blanket-run-local` if needed. Reruns insert missing records while preserving existing balances and assignments. The local test suite loads the same fixtures into its own in-memory table.

| Record | DynamoDB key | What it tracks |
| --- | --- | --- |
| Shelter request | `REQUEST#<id>` / `METADATA` | Need, stock at the shelter, incoming deliveries, deadline, receiving window, shortage, status, and assignment. |
| Hub | `HUB#<id>` / `STOCK` | Location and available and reserved quantities at this hub. |
| Shelter | `SHELTER#<id>` / `METADATA` | Location and default receiving window. Each request records its own deadline and window. |
| Volunteer | `VOLUNTEER#<id>` / `METADATA` | Availability, capacity, active trip, consecutive trips, and optional cooldown end time in Unix seconds. |
| Trip | `TRIP#<id>` / `METADATA` | Request, assignment, route, pickup and drop-off counts, stock on board, and hub check-in. |
| Detour offer | `TRIP#<id>` / `OFFER#<id>` | Receiving shelter, offered quantity, added time, expiry, volunteer decision, and optional requeue. |

Track each blanket in one stock bucket at a time. Assignment moves it from hub available to hub reserved. Pickup moves it on board. A drop-off moves it to delivered, and hub check-in moves returned stock back to hub available.

Create a request with the intake endpoint, then send a JSON body like this to `POST /requests/{requestId}/dispatch`.

```json
{"hubId": "hub-a", "volunteerId": "volunteer-a"}
```

For the 20-blanket example, this creates a trip for 20 blankets, moves `hub-a` from 180 available to 160 available and 20 reserved, marks `volunteer-a` busy, and updates the request to `assigned`. The operation commits all four records in one DynamoDB transaction. The trip response contains `tripId`, `requestId`, `shelterId`, `hubId`, `volunteerId`, `reservedQuantity`, and `status` (`reserved`).

- `201` creates the trip. `200` returns the same trip when the request, hub, and volunteer match an existing reservation.
- `409` indicates an existing different assignment, a request with no shortage, or a selection that cannot be reserved. For example, `shelter-a` belongs to Kamla Nagar, so dispatch from a different service hub is rejected.
- `400` indicates invalid input. `404` indicates an unknown request.

The request lookup includes the assigned IDs and updated version after reservation. This endpoint supports an explicit manual assignment. Dispatch checks travel from volunteer to hub to shelter against the receiving window and deadline, and returns `409` if arrival is too late.

## Step 5. Complete the normal trip

Send this shape to each movement route. Generate a new UUID for each physical movement and reuse it when retrying.

```json
{"operationId": "86aa3a05-94d9-4b37-8991-bb40907d2bf1", "quantity": 21}
```

1. **Pickup.** For the 20-blanket reservation at `hub-a`, record a pickup of 21. The backend uses the latest request shortage and permits up to 5% of the planned load in spares, rounded down and capped at 10, subject to hub stock and volunteer capacity. Pickup clears the reserved stock for the trip and sets its status to `out_for_delivery`.
2. **Drop-off.** Record 20 delivered to the assigned shelter. For split drop-offs at that shelter, submit each count with its own operation ID. Delivery reduces the request's remaining shortage and the trip's on-board count.
3. **Hub check-in.** Record the one remaining blanket returned to `hub-a`. The reported count must equal the on-board count. A call with quantity 0 closes a trip that returned empty. Check-in sets the trip to `completed`, frees the volunteer, and starts a 15-minute cooldown after every second completed trip. Requests with an outstanding shortage after check-in are marked `delivery_incomplete` for follow-up.

Each movement returns HTTP `200` with the trip as recorded by that operation. A repeat with the same operation ID and quantity returns the same response. Use the trip lookup to fetch the latest state. Invalid input returns `400`, unknown trips return `404`, and invalid transitions, overcounts, or conflicting retries return `409`.

Automatic and manual trips use the same pickup, delivery and return rules.

## Step 6. Handle a shelter change and an optional detour

1. **Revise the shortage.** Send `{"blanketsNeeded": 5, "expectedVersion": 3}` to `PATCH /requests/{requestId}`. Use the version from the latest request lookup. When a 30-blanket load is on board, the revision leaves 5 needed at the primary shelter and 25 available for return or a detour. A reduction of at least 100 blankets and at least half the original need returns `409` with `manualReviewRequired: true`. After confirmation, include `"confirmBulkReduction": true`.
2. **Create an offer.** Send a UUID `offerId`, an existing `targetRequestId` at a different shelter, `quantity`, the current simulated `position` (for example `{"x": 3, "y": 2}`), and `requeueOnFailure` (defaults to false) to `POST /trips/{tripId}/offers`. The server checks surplus, target demand, and a maximum of five added minutes. It compares the return route with and without the extra stop after the primary shelter if that delivery is still outstanding. The target request shows `awaiting_volunteer`.
3. **Resolve the offer.** The offer response supplies `addedMinutes`, `quantity`, and `expiresAt` in Unix seconds for the three-minute countdown. Accept and decline use the routes above with no body. An accepted offer reserves part of the existing on-board stock for the target. Decline or expiry restores an opted-in request to `pending_dispatch` using the same request ID. An opted-out request moves to `detour_unassigned`, where the shelter can confirm its need with another revision. Accepting at or after expiry returns `409`. The scheduled expiry event processes offers when the browser is closed, and an offer lookup also resolves an expired pending offer.
4. **Deliver and return.** For the primary shelter, use the regular drop-off payload for 5. To deliver 15 to the detour shelter, include the accepted `offerId` in the drop-off payload along with `operationId` and `quantity`. Check 10 blankets into the original hub. If the offer is declined or expires, deliver the primary 5 and check 25 back in. Hub check-in requires the active offer to be resolved, including delivery of accepted detour stock.

An offer permits one extra shelter at a time. The travel comparison uses simulated locations and the hub remains the final stop for check-in. Driver-to-driver handoffs are a stretch goal.

PATCH accepts any subset of `blanketsNeeded`, `blanketsOnHand`, `incomingDeliveries`, `neededBy`, `receivingStartsAt` and `receivingEndsAt`, with `expectedVersion`. Unsupported fields return `400`. A request reduced to zero becomes `cancelled`. Before pickup, the reservation and volunteer are released atomically. On the road, the trip can return its stock to the hub and the request remains cancelled at check-in.

## Connect the views and verify the demo

- **Shelter view** uses request intake, change request, detour popup, and delivery status.
- **Volunteer view** uses six map dots, trip assignment, pickup, the acceptance timer, and drop-off.
- **Hub view** uses stock, pickup totals, and check-in totals.
- **Demo order** is a normal trip assigned without a coordinator, followed by the 30-to-5 scenario. Record the accepted branch and the late-accept branch. Show where all 30 blankets landed.
- **Concurrency checks** cover simultaneous dispatches against one request, two requests competing for the same stock or volunteer, duplicate pickup/drop-off/check-in submissions, and Accept racing with expiry. Each physical movement must be recorded once.

Use simulated locations and travel times for the hackathon demo.

## P3 and P4 frontend handoff

### Automatic dispatch

After `POST /requests` returns a positive `shortage`, call `POST /requests/{requestId}/auto-dispatch` as the shelter, with no JSON body needed. The response contains `requestId`, `trip` (or `null` if waiting), and `candidates`. Every candidate explains eligibility or the reason for being skipped. Eligible candidates include their best `hubId`, `travelMinutes`, `tripsToday`, `rank`, and `selected`. The rule first excludes unavailable, off-shift, cooldown, undersized or late candidates. Within five minutes of the fastest eligible route, fewer completed trips today wins, with travel time and ID as deterministic tie-breakers. Counts reset by the India calendar day.

An offered trip is `awaiting_acceptance` with `jobStatus: pending` and `jobExpiresAt` (Unix seconds). Stock and the volunteer are held immediately. Only the selected volunteer may call `POST /trips/{tripId}/accept` or `/decline`, without a body. Accept moves the trip to `reserved`; decline or expiry releases stock and tries the next eligible volunteer. The minute-based scheduler retries waiting requests; if a round has no candidates it waits five minutes before starting another round. A late accept returns `409`. Poll `GET /board` for the current assignment.

### Nearby spare blankets

Call `GET /surplus` as a shelter. The response is `{"surplus": [{"tripId": "<uuid>", "quantity": 25, "addedMinutes": 2, "position": {"x": 3, "y": 2}}]}`. Simulated position is the primary shelter location. Claim with `POST /surplus/{tripId}/claim`:

```json
{"requestId":"<new UUID>","offerId":"<new UUID>","quantity":15,"requeueOnFailure":true}
```

The server creates the shelter's new request and the pending detour in the same transaction. Supply `neededBy`, `receivingStartsAt`, and `receivingEndsAt` if the shelter has a specific window; the default is now through the next two hours. Reuse both UUIDs to retry. The response is the regular detour offer, and the existing offer accept/decline and delivery routes apply. A failed or conflicting claim leaves no extra request behind.

### Extra demo controls

- Reconfirmation: `POST /requests/{requestId}/confirm` with `{"expectedVersion": 3}`. Pickup requires shelter confirmation within the last 15 minutes. Editing the request refreshes confirmation and invalidates any earlier bulk phone confirmation.
- Bulk phone confirmation: after the team actually makes the confirmation call, the shelter sends `{"expectedVersion": 3, "phoneConfirmed": true}` to the confirmation route. Loading 100 or more requires a recent attestation. Phone calling itself is handled by the team.
- Shift: `PATCH /volunteers/me/shift` with `{"onShift": false}` or `true`. The volunteer must finish their active trip before going off shift. `GET /board` exposes `onShift` and `tripsToday` for volunteers.
- Activity: `GET /activity` returns `{"activity": [...]}` with recent actor, action, HTTP status, time (Unix seconds), and related IDs. Includes rejected late accepts and scheduled expiry. Events are visible to the actor and parties associated with the request/trip.

## Run the local backend checks

```powershell
python -m pip install "moto[dynamodb]>=5,<6"
python -m unittest discover -s tests -v
```

These tests use Moto to emulate DynamoDB. They cover intake, demo data, reservation, the normal trip, shelter revisions and cancellations, travel deadlines, detour decisions, authorization, and the role-scoped board.

## Deploy the backend to the Sydney dev stack

1. Sign in to the team's development AWS account and open **CloudShell** in Sydney (`ap-southeast-2`). It comes with the AWS CLI, SAM CLI, and Boto3. [CloudShell tools and credentials](https://docs.aws.amazon.com/cloudshell/latest/userguide/working-with-aws-cli.html)
2. Run `aws sts get-caller-identity` and check that it reports the intended account and identity. The deployer needs permission to run CloudFormation, upload the Lambda package to S3, and create the API Gateway, Lambda, DynamoDB, and Lambda IAM resources in the template.
3. Check out the backend update branch in CloudShell and run the SAM commands from its `backend/` directory.

```bash
export AWS_REGION=ap-southeast-2
sam validate --lint --region "$AWS_REGION"
sam deploy --template-file template.yaml --stack-name blanket-run-dev \
  --region "$AWS_REGION" --resolve-s3 --capabilities CAPABILITY_IAM --confirm-changeset
```

Review the CloudFormation change set before confirming. For the existing development stack, only apply routine in-place updates that preserve the API, stage, Delhi table, and their outputs. The Lambda uses the SDK included in its Python runtime. [SAM deploy options](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/sam-cli-command-reference-sam-deploy.html) · [Lambda Python runtime dependencies](https://docs.aws.amazon.com/lambda/latest/dg/python-package.html)

4. After deployment, create or reuse a private codes file outside the repository and verify the seeded demo and live routes. Replace `YOUR_DEV_ACCOUNT_ID` with the intended account ID:

```bash
python3 -m scripts.verify_release --account YOUR_DEV_ACCOUNT_ID --codes-file "$HOME/blankit-demo-codes.json"
```

The release check seeds the 22 Delhi demo records, provisions hashed login records, creates isolated synthetic test data and verifies browser authorization, the board, CORS, the normal trip, detour acceptance and scheduled expiry. It takes several minutes. Share the API base URL and relevant demo login codes privately with the frontend developer.


## Username and password sign-in

`POST /login` with `{"username", "password"}` needs no bearer code. It returns `{"code", "expiresAt"}`, and that code works like a login code for seven days. A wrong pair gets 401. Usernames come from the demo names (`asha`, `shelter-a`, `kamla-nagar`). DynamoDB stores salted scrypt hashes under `USER#<username>`, and a demo reset keeps them.

Create the passwords in a private file outside the repository, then store their hashes:

```sh
python -m scripts.demo_passwords --passwords-file /private/path/blankit-passwords.json --account YOUR_DEV_ACCOUNT_ID
```

The admin does not have a password. The admin code below is used instead.

## Demo reset and administrator login

One application admin code can act as any of the 22 existing demo identities. Send it as a bearer code and optionally include `X-Act-As: role/entityId` (for example `volunteer/volunteer-a`, `shelter/shelter-a`, or `hub/hub-b`). Without that header the admin acts as Kamla Nagar. `GET /board` returns `actor.admin: true` for admin sessions. All ordinary role permissions continue to apply to the selected identity; ordinary codes ignore the X-Act-As header.

Call `POST /demo/reset` with `{"confirm": true}` using the admin code (any selected actor) or the Kamla Nagar hub code. The response contains `{"reset": true, "recordsCleared": n, "recordsRestored": 22}`. Reset clears the shared demo's requests, trips, offers, scheduled expiry records, stock receipts, and activity. It restores hub balances, shelter settings, volunteer profiles, positions, shifts, daily trip counts and cooldowns from the same Delhi catalog used for seeding. All actor credentials and the admin credential survive. Reset is shared by all clients; the UI should confirm and refresh after success, and retry after HTTP 409 when the backend is busy. The API and scheduler serialize with reset. A timed-out reset can be retried using the same endpoint.

Provision the application admin privately in CloudShell:

```bash
python3 -m scripts.demo_admin --account 566294575294 --codes-file "$HOME/blankit-admin-code.json"
```

The code is stored only as a hash in DynamoDB. Share it privately with the frontend teammate and judges. It authorizes the demo application on AWS; infrastructure console access uses individual AWS identities.
