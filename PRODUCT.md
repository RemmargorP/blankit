# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack
Vite + React 18 + TypeScript + Tailwind CSS v4, React Router, Radix UI primitives (headless, accessible), Lucide icons, Motion for animation. Chosen by the user for "highest modularity, community and library support". Client SPA only; the backend (API Gateway HTTP API → TypeScript Lambda → DynamoDB, via AWS SAM) is owned by two teammates. The front-end talks through one typed API client interface with a swappable in-memory mock that enforces the real rules; `VITE_API_BASE` points it at the deployed API.

## Users
- **Shelter coordinators** at three seeded, preverified shelters. They raise or change a blanket request against a deadline and receiving window, confirm need, and respond to surplus offers from trips already on the road.
- **Volunteer drivers** (six seeded). They accept or decline one offer at a time, pick up at the hub, drop off, and decide on optional detours under a 3‑minute server deadline, usually from a phone in a car.
- **Hub staff** at one pickup hub. They check stock out to volunteers and back in; they do not dispatch.
- **Hackathon judges** watching a sub‑3‑minute demo: they need to see one event land across all three roles.

## Product Purpose
Blankit (a play on the quick-commerce app Blinkit; visually unrelated) is the coordinator for a volunteer-run winter clothing drive. A shelter states need, the app reserves hub stock and offers the job to the most suitable volunteer by clear rules, and handles mid-trip demand changes without silently rerouting anyone or losing track of a single blanket. Humans handle disputes and exceptions, not each assignment. Success: every blanket is accounted for (hub + on‑vehicle + delivered = initial), and no one sits on WhatsApp assigning trips.

## Positioning
Rule-based, explainable dispatch with physical custody tracking: every decision shows why a volunteer was ranked or skipped, every offer has one server-decided outcome, and spare stock on a moving vehicle can be offered to a nearby shelter with explicit consent from both sides.

## Operating Context
- Workflow A: shelter intake (target − on hand − confirmed inbound = net need, explicit confirmation, receiving window) → automatic dispatch with a short expiring hold → pickup moves units to volunteer custody → drop-off records actual accepted quantity.
- Workflow B: shelter cuts demand after pickup (e.g. 30 → 5) → surplus lot → expiring surplus popup to viable shelters → shelter claims an exact amount with optional fallback checkbox → volunteer gets 3 minutes to accept/decline → reconciliation (A 5, B 15, hub return 10).
- Fairness: two back-to-back trips, then a 15–30 min cooldown (default 15), enforced server-side.
- Buffer: extras = min(10, floor(0.05 × qty)), on-vehicle, never counted as delivered.
- Bulk changes (e.g. 500 → 100, threshold 100) raise a review flag and return path, never a broadcast.
- Live views poll; no WebSockets.

## Capabilities and Constraints
- MVP: blankets only, one hub, three shelters, six volunteers, a small mock map and deterministic travel-time matrix. All positions and times are simulated and must be labelled as such.
- Not built: real identity verification, GPS, routes service, SMS/chat, payments, multi-hub, ML. Driver-to-driver handoff is stretch only.
- Mutations carry an idempotency key and expected version; conflicts return 409 with current state. Client timers are display only; the server decides expiry.
- UI must keep these states visually distinct: available, committed/inbound, awaiting volunteer, loaded/carrying, delivered, returned.
- Required copy: “The volunteer may decline. Your delivery is not confirmed yet.” / checkbox “If this delivery doesn't happen, keep this quantity as a regular request.” / pending status “Awaiting volunteer”.
- Seeded actors get scoped identities; the UI never sends a trusted role or actor ID. A demo role switcher is in scope for the first draft.

## Brand Commitments
- Name: **Blankit**.
- User-pinned visual constraint: a winter theme of white and blue, the blue running from sky blue to light blue with a soft hue shift. Not Blinkit's yellow/green quick-commerce look.

## Evidence on Hand
Two planning briefs (Blanket_Run_AWS_Build_Prompt.md, Blanket_Run_Team_Brief.docx). No real shelters, addresses, phone numbers, recipients, photos, or metrics exist; all demo data is synthetic and must be labelled. Do not invent impact numbers or partner names.

## Product Principles
1. Every blanket is accounted for: show where each unit physically is, never infer delivery from a plan.
2. Explain every automatic decision in plain words: who was picked, who was skipped, and why.
3. Nothing changes a person's commitment without their consent: offers are optional, pending is never shown as confirmed.
4. The server is the clock and the referee; the screen reflects, it does not decide.
5. Fair to volunteers: rest is enforced, not negotiable because the queue is long.

## Accessibility & Inclusion
Volunteers use this one-handed on a phone, often outdoors in cold and glare: large touch targets, high-contrast state labels that never rely on colour alone, readable countdowns. WCAG 2.2 AA as the floor.
