# Blankit
Blankit - A Pickup to shelter blanket/jacket delivery app, with the help of volunteers, and co-ordination system.

## Blankit-Backend-update1

Hey guys, the backend is ready to try locally. Here’s what works:

- A shelter can request blankets, change how many it needs, and check the shortage.
- We can pick a hub and volunteer, reserve blankets, and track pickup, delivery, and returns. The demo has 7 hubs, 12 shelters, and 6 volunteers.
- If a shelter needs fewer blankets mid-trip, another shelter can ask for the extras. The driver has 3 minutes to accept. If the offer expires, the second shelter can keep its request in the queue.
- We tested a trip where the driver picked up 30, dropped 5 at one shelter and 15 at another, and brought 10 back. Retrying a button press with the same operation ID only counts the movement once.

All 22 local tests passed. The original request form and lookup were tested on AWS. The newer routes still need the Sydney deployment and live checks.

**When you’re around tomorrow**, go ahead and try connecting the frontend! Drop the repo + branch here (a zip works too), and a preview link if you have one. Lmk how you're doing login, which screens are still on fake data, and what felt confusing in the UI. I'll handle the AWS update on my end.

Also agreed on the problem-statement research. Let's find out from shelters, donation hubs and volunteers what they actually struggle with. How do they track shortages right now? What happens if a delivery changes midway, or a volunteer can't make it? Which steps take the most time? We can use that to make the UI and our demo more focused.

The route list, example requests, and local test command are in the [backend README](backend/README.md).
