# Blankit

## Delhi backend update

The Delhi demo has four hubs including Kamla Nagar, eight shelters and ten volunteers. The existing Sydney demo is still live. [Delhi integration guide](backend/DELHI_HANDOFF.md)

Blankit - A Pickup to shelter blanket/jacket delivery app, with the help of volunteers, and co-ordination system.

## Blankit-Backend-update1

Hey guys, the backend is ready to try locally. Here’s what works:

- A shelter can request blankets, change how many it needs, and check the shortage.
- We can pick a hub and volunteer, reserve blankets, and track pickup, delivery, and returns. The demo has 7 hubs, 12 shelters, and 6 volunteers.
- If a shelter needs fewer blankets mid-trip, another shelter can ask for the extras. The driver has 3 minutes to accept. If the offer expires, the second shelter can keep its request in the queue.
- We tested a trip where the driver picked up 30, dropped 5 at one shelter and 15 at another, and brought 10 back. Retrying a button press with the same operation ID only counts the movement once.

## Backend update 2

Aryan, all four sections from your backend TODO are implemented. We now have:

- Private bearer-code login for all 25 demo actors, with role and ownership checks.
- Browser CORS for localhost on port 5173 and a configurable hosted origin.
- `GET /board` with the signed-in actor and the data their role can see. [Sample response](backend/demo/board.example.json).
- Correct cancellation, stock release, deadline checks and request edits.

- Automatic dispatch ranks volunteers by travel time and trips today, reserves stock, and retries after a decline or expiry.
- Volunteers can accept or decline a job; shelters can discover and claim nearby spare blankets without creating a separate request first.
- Activity history, request and bulk phone confirmation, and volunteer shift controls.

All 38 local tests passed. We use the existing Sydney API URL and will share the demo login codes privately. Call the routes in the backend README using the code entered at runtime.

**When you’re around tomorrow**, go ahead and try connecting the frontend! Lmk once the browser login, board, dispatch and surplus popup are connected. Send the hosted frontend URL when you have one so we can allow its origin in CORS, and tell me if you hit any API errors.

Also agreed on the problem-statement research. Let's find out from shelters, donation hubs and volunteers what they actually struggle with. How do they track shortages right now? What happens if a delivery changes midway, or a volunteer can't make it? Which steps take the most time? We can use that to make the UI and our demo more focused.

The route list, example requests, and local test command are in the [backend README](backend/README.md).
