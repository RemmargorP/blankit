# Blankit · front-end

Blankit coordinates a volunteer-run winter blanket drive. A verified shelter states its need, the app holds stock at the hub and offers the job to the best-placed volunteer by explicit rules, and mid-trip changes are handled without silently rerouting anyone or losing a blanket.

This folder is the **React + TypeScript SPA** (shelter, volunteer and hub views). The AWS backend (API Gateway HTTP API → Lambda → DynamoDB, deployed with SAM) is built separately. The UI talks to it through one interface, `src/api/client.ts`. Until the backend is deployed, a mock server in the browser (`src/mock/engine.ts`) enforces the same rules.

## Run it

```bash
npm install
npm run dev        # http://localhost:5173, uses the in-browser mock server
npm test           # 20 engine tests covering the brief's proof scenarios
npm run build      # typecheck + production build into dist/
```

> **Backend status:** this branch runs on the in-browser mock only. It can't connect to the backend on `main` yet, even once that is deployed to Sydney: that API uses different routes and data, accepts only AWS IAM-signed requests, and has no CORS setup for browsers. The variables below will work once an API implements the contract in this README.

To point it at an API that implements that contract, copy `.env.example` to `.env.local` and set:

```bash
VITE_API_BASE=https://<api-id>.execute-api.<region>.amazonaws.com
VITE_DEMO_TOKENS={"act-hub":"…","act-sh-a":"…"}   # per-actor demo tokens issued by the backend
```

The backend derives role and actor from the bearer token. The browser never sends a trusted role or actor id.

## Stack

Vite · React 19 · TypeScript · Tailwind CSS v4 (tokens in `src/styles.css`) · Radix primitives (select, popover, checkbox) · Lucide icons · Motion · React Router. Fonts are self-hosted from npm: Bricolage Grotesque for display and Shantell Sans for UI text, both swappable via `--font-display` / `--font-ui`.

## Layout

```
src/api/        contract types, client interface, mock + HTTP clients
src/mock/       engine (all dispatch / surplus / custody rules), seed data, demo scenarios, tests
src/map/        generated Bhopal map layers (do not edit by hand)
src/state/      session: actor, polling, server-time offset, command runner
src/components/ shell, map, shared UI
src/views/      BoardView (hub), HubView (stock desk), ShelterView, VolunteerView, ActivityView
scripts/map/    Overpass query + generator for the map
```

## API contract (what this front-end expects)

Every `POST`/`PUT` carries an `Idempotency-Key` header. Edits send `expectedVersion`. Conflicts return `409 { code, message, current }`. Times are epoch ms from the server clock; the client only displays countdowns.

| Method | Path | Body |
|---|---|---|
| GET | `/v1/demo/actors` | seeded actors for the demo sign-in |
| GET | `/v1/board` | role-scoped board (see `Board` in `src/api/types.ts`) |
| GET | `/v1/surplus` | surplus popups for the calling shelter |
| POST | `/v1/requests` | `{ draft, confirm }` |
| PUT | `/v1/requests/{id}` | `{ draft, confirm, expectedVersion }` |
| POST | `/v1/requests/{id}/reconfirm` · `/cancel` | `{ expectedVersion }` |
| POST | `/v1/requests/{id}/bulk-contact` | `{}` (hub) |
| POST | `/v1/surplus/{lotId}/claims` | `{ quantity, fallbackOptIn }` |
| POST | `/v1/offers/{id}/accept` · `/decline` | `{ expectedVersion }` |
| POST | `/v1/volunteers/me/shift` | `{ onShift }` |
| POST | `/v1/trips/{id}/advance` | `{}` (simulated movement) |
| POST | `/v1/trips/{id}/checkout` | `{ quantity, expectedRouteRevision, bulkContactConfirmed }` |
| POST | `/v1/trips/{id}/dropoff` | `{ stopId, accepted, routeRevision }` |
| POST | `/v1/trips/{id}/checkin` | `{ quantity }` |
| POST | `/v1/admin/reset` | hub token only |

`src/mock/engine.ts` is the reference implementation. Each command's audit entry names the DynamoDB transaction and condition expressions it stands for (for example `Offer PENDING→ACCEPTED (cond: status = PENDING AND :now < expiresAt)`). The Activity view shows these when "Show DynamoDB writes" is on.

## What is simulated

- **Map:** real OpenStreetMap data for central Bhopal (© OpenStreetMap contributors, ODbL), downloaded once and rendered offline. Hub, shelter and volunteer positions are invented, and no real addresses are used.
- **Travel times:** deterministic, from map distance (`travelMinutes` in `src/mock/seed.ts`). They are not a routing service.
- **Movement:** volunteers move with "Drive / Arrive (simulated)" buttons. There is no GPS.
- **People:** three preverified shelters and six volunteers, all fictional.
- **Clock controls and scenarios** in the Demo menu exist only in the mock. The real API never takes time from the browser.

## Demo script (~2:40)

Rehearsal links, mock only: `/board?scenario=surplus&as=act-hub`, `/volunteer?scenario=detour&as=act-v-asha`, `/shelter?scenario=surplus&as=act-sh-b`. You can also use **Demo → Jump to a moment**.

1. **Verify need (0:00):** as Shelter A, ask for 30. The arithmetic shows target − on hand − inbound, and the shelter ticks the explicit confirmation.
2. **Pick from six dots (0:25):** switch to Hub. The board shows "Why Asha", with the ranking, the fairness tie-break and each skipped volunteer with its reason. The held stock appears as a marigold basting line.
3. **Accept, load, drive (0:50):** as Asha, accept. Arrive at the hub, then the hub checks out 30. Drive halfway.
4. **Change demand (1:10):** as Shelter A, change 30 → 5. Shelter B gets the spare-blankets popup (25 available, about 5 extra minutes). B picks 15, sees "The volunteer may decline. Your delivery is not confirmed yet.", optionally ticks the fallback box, and submits. B's status is **Awaiting volunteer**.
5. **Consent (1:40):** Asha sees +5 min via B against returning 25, with a 3-minute server deadline, and taps "Add the stop".
6. **Reconcile (1:55):** drop 5 at A and 15 at B, then the hub checks in 10. The ledger shows 280 at hub + 0 on vehicles + 20 delivered = 300.
7. **Conflict (2:15):** Demo → Race on a pending offer. The late accept is rejected and the expiry wins. Activity → Conflicts shows the logged write.

## Tests

`npm test` runs `src/mock/engine.test.ts`. It covers net-need arithmetic, hands-off dispatch with reasons, decline → next volunteer, the two-trip cooldown, 40 → 42 absorbed by the buffer without a reroute, 30 → 5 with B 15 and hub 10, the no-takers return of 25, declined or expired detours with fallback creating exactly one 15-blanket request, parallel claims (single winner), accept vs expiry at the exact deadline, stale-route delivery, duplicate taps, pickup after an expired confirmation, a bulk load and bulk cut, and role-scoped reads.

## Refreshing the map

```bash
curl -s --data-urlencode "data@scripts/map/query.overpassql" https://overpass-api.de/api/interpreter -o data/bhopal.osm.json
python3 -I scripts/map/build-bhopal.py
```
