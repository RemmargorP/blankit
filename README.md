# Blankit

Blankit coordinates a volunteer-run winter blanket drive in Delhi. Shelters ask for blankets, hubs approve and hold the stock, and the best-placed driver is asked first. When plans change mid-trip, nobody is silently rerouted and every blanket stays accounted for.

**Live app:** https://blankit.amplify.app (ask the team for a login)

Built for the AWS Winter Hacks hackathon.

## What it does

- **Shelters** say how many blankets they need and by when. Blankit works out the shortfall.
- **Hubs** approve requests, hand over stock and check leftovers back in. A hub that runs low asks the main hub for more.
- **Drivers** get one job at a time with 3 minutes to accept. They are ranked by travel time, then trips today, then how much they carry.
- **If a shelter needs fewer** while the driver is on the road, a shelter nearby can take the spare blankets.
- **If a shelter urgently needs more**, shelters within 10 minutes can share some of theirs. The same driver collects them, and the shelter that helped is restocked first.
- **The admin** sees the whole network, who has to act next, and every API call with the DynamoDB records it changes.

The demo has 4 hubs, 8 shelters and 10 drivers around Kamla Nagar. The main hub starts with 500 blankets and the other three with 100 each.

## How it's built

```
React app  ──HTTPS──▶  API Gateway  ──▶  Lambda (Python)  ──▶  DynamoDB
                            │                  ▲
                     Lambda authorizer   EventBridge, every minute
```

| AWS service | Used for |
|---|---|
| Amplify Hosting | The website |
| API Gateway (HTTP API) | Every action in the app |
| Lambda | The rules, and the login check on each call |
| DynamoDB | Requests, trips, stock and the activity log. Each blanket movement is one transaction, so two people can't move the same blanket |
| EventBridge | Expires unanswered offers and retries waiting requests |
| CloudFormation (SAM) | Deploys everything from [backend/template.yaml](backend/template.yaml) |

The app is React 19, TypeScript, Vite and Tailwind CSS, with Leaflet for the map. It also runs as an Android app from the same code.

## Run it

You need Node.js. The app opens on http://localhost:5173.

```bash
npm install
npm run dev:mock
```

| Command | Backend |
|---|---|
| `npm run dev` | The AWS backend. Copy `.env.example` to `.env.local` and set `VITE_API_BASE` |
| `npm run backend:local`, then `npm run dev:local` | The same Lambda code on your computer, with simulated DynamoDB. Needs [uv](https://docs.astral.sh/uv/) |
| `npm run dev:mock` | None. Simpler rules inside the browser, on a Bhopal map |

**Signing in:** each hub, shelter and driver has a username and password, and sees only their own page. The admin signs in at `/admin-login` with one admin code that can act as anyone. Ask the team for them. Never commit a code or put one in `.env.local`, because `VITE_` values end up in the public JavaScript.

**Publishing the site:** run `npm run build`, then `aws amplifygen3 deploy --prebuilt dist -e production`. The API only answers addresses it knows, so a new site address has to be set as `HostedFrontendOrigin` when deploying the backend.

**Android:** `android/build.sh` builds `Blankit.apk` with the Android SDK and a JDK. No Gradle is needed.

## Tests

```bash
npm test
```

```bash
cd backend && uv run --no-project --python 3.12 --with "moto[dynamodb]>=5,<6" --with tzdata python -m unittest discover -s tests
```

The first runs 31 app tests. The second runs 62 backend tests against a simulated DynamoDB.

## What is simulated

- **People and places:** all shelters and drivers are invented, and their positions aren't real addresses. Shelters are treated as already verified.
- **Driving:** there is no GPS. The app estimates positions from time passed, and **Drive** and **Arrive** skip ahead.
- **Travel times:** worked out from a distance grid, not from live traffic.
- **Roads and map:** real OpenStreetMap data (© OpenStreetMap contributors, ODbL).
- **Hub refills and donations** arrive at once.

## Where things are

```
src/api/        the app's connection to AWS, and the offline mock
src/views/      pages for the admin, hubs, shelters and drivers
src/components/ maps, stock bar and shared parts
src/map/        road network used to draw routes
backend/src/    Lambda code: requests, dispatch, trips, detours, urgent help, hub refills
backend/tests/  backend tests
android/        the Android app
scripts/        local backend and map tools
```

[Demo guide](DEMO_GUIDE.md) · [Backend and API guide](backend/README.md) · [Delhi network](backend/DELHI_HANDOFF.md)

## Built with AI tools

The app and parts of the backend were written with Claude Code.
