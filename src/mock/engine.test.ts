import { describe, expect, it } from 'vitest';
import { ApiError, type Actor, type JobOffer, type RequestDraft } from '../api/types';
import { Engine } from './engine';
import { ACTORS } from './seed';

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 18, 12, 30); // 18:00 IST

function setup(config = {}) {
  let t = T0;
  const clock = { advance: (ms: number) => (t += ms) };
  const e = new Engine({ now: () => t, config });
  return { e, clock };
}

const actor = (id: string): Actor => ACTORS.find((a) => a.id === id)!;
const hub = actor('act-hub');
const shA = actor('act-sh-a');
const shB = actor('act-sh-b');
const shC = actor('act-sh-c');
const asha = actor('act-v-asha');
const meera = actor('act-v-meera');
const zoya = actor('act-v-zoya');

let k = 0;
const key = () => `k${k++}`;

const draft = (target: number, onHand = 0, externalInbound = 0): RequestDraft => ({
  target,
  onHand,
  externalInbound,
  window: { start: T0, end: T0 + 4 * 60 * MIN },
});

/** The pending job for `v`; other volunteers offered first decline so the test controls who drives. */
function pendingJob(e: Engine, v: Actor): JobOffer {
  for (let i = 0; i < 6; i++) {
    const o = e.board(hub).offers.find((x) => x.kind === 'job' && x.status === 'PENDING') as JobOffer | undefined;
    if (!o) break;
    if (o.volunteerId === v.volunteerId) return o;
    e.respond(actor(`act-${o.volunteerId}`), o.id, 'decline', { idempotencyKey: key() });
  }
  throw new Error(`no pending job for ${v.name}`);
}

function arrive(e: Engine, v: Actor, tripId: string) {
  while (e.board(v).trips.find((x) => x.id === tripId)!.progress < 1) e.advance(v, tripId, { idempotencyKey: key() });
}

function invariantOk(e: Engine) {
  const inv = e.board(hub).invariant;
  expect(inv.hub + inv.onVehicles + inv.delivered).toBe(inv.expected);
  expect(inv.ok).toBe(true);
}

/** Request → accept → arrive at hub → check out `load`. Returns trip id. */
function dispatchAndLoad(e: Engine, shelter: Actor, v: Actor, target: number, load?: number) {
  const r = e.submitRequest(shelter, { draft: draft(target), confirm: true }, { idempotencyKey: key() });
  const offer = pendingJob(e, v);
  e.respond(v, offer.id, 'accept', { idempotencyKey: key() });
  const trip = e.board(v).trips.find((t) => t.status === 'RESERVED')!;
  arrive(e, v, trip.id);
  e.checkout(hub, { tripId: trip.id, quantity: load ?? trip.reserved, expectedRouteRevision: trip.routeRevision }, { idempotencyKey: key() });
  return { tripId: trip.id, requestId: r.id };
}

function driveAndDrop(e: Engine, v: Actor, tripId: string, accepted?: number) {
  arrive(e, v, tripId);
  const t = e.board(v).trips.find((x) => x.id === tripId)!;
  const stop = t.stops[t.nextStop];
  return e.confirmDropoff(v, { tripId, stopId: stop.id, accepted: accepted ?? stop.allocated, routeRevision: t.routeRevision }, { idempotencyKey: key() });
}

describe('Workflow A: intake and dispatch', () => {
  it('shows net need arithmetic: 30 − 15 on hand − 5 inbound = 10', () => {
    const { e } = setup();
    const r = e.submitRequest(shA, { draft: draft(30, 15, 5), confirm: true }, { idempotencyKey: key() });
    expect(r.netNeed).toBe(10);
    expect(r.quantity).toBe(10);
  });

  it('dispatches hands-off, explains the pick, and delivers with the invariant intact', () => {
    const { e } = setup();
    const { tripId, requestId } = dispatchAndLoad(e, shA, asha, 30);
    const job = e.board(hub).offers.find((o) => o.kind === 'job') as JobOffer;
    expect(job.volunteerId).toBe('v-asha');
    expect(job.ranking[0].reason).toMatch(/fewer trips today/);
    expect(job.ranking.find((c) => c.volunteerId === 'v-ravi')!.reason).toMatch(/Resting/);
    expect(job.ranking.find((c) => c.volunteerId === 'v-dev')!.reason).toMatch(/Carries 8/);
    invariantOk(e);
    driveAndDrop(e, asha, tripId);
    const b = e.board(hub);
    expect(b.requests.find((r) => r.id === requestId)!.delivered).toBe(30);
    expect(b.trips.find((t) => t.id === tripId)!.status).toBe('COMPLETED');
    invariantOk(e);
  });

  it('declined offers release the hold and go to the next volunteer', () => {
    const { e } = setup();
    e.submitRequest(shA, { draft: draft(20), confirm: true }, { idempotencyKey: key() });
    const freeBefore = e.board(hub).inventory.free;
    e.respond(asha, pendingJob(e, asha).id, 'decline', { idempotencyKey: key() });
    const next = e.board(hub).offers.find((o) => o.status === 'PENDING')!;
    expect(next.volunteerId).not.toBe('v-asha');
    expect(e.board(hub).inventory.free).toBe(freeBefore);
  });

  it('enforces the two-trip cooldown and lifts it after 15 minutes', () => {
    const { e, clock } = setup();
    for (let i = 0; i < 2; i++) {
      const { tripId } = dispatchAndLoad(e, shA, asha, 10);
      driveAndDrop(e, asha, tripId);
    }
    const v = e.board(hub).volunteers.find((x) => x.id === 'v-asha')!;
    expect(v.state).toBe('cooldown');
    e.submitRequest(shA, { draft: draft(10), confirm: true }, { idempotencyKey: key() });
    const third = e.board(hub).offers.find((o) => o.status === 'PENDING') as JobOffer;
    expect(third.volunteerId).not.toBe('v-asha');
    expect(third.ranking.find((c) => c.volunteerId === 'v-asha')!.reason).toMatch(/Resting after 2 trips/);
    clock.advance(15 * MIN);
    expect(e.board(hub).volunteers.find((x) => x.id === 'v-asha')!.state).toBe('available');
  });

  it('40 → 42 is covered by the two-blanket buffer without a reroute', () => {
    const { e } = setup();
    const r = e.submitRequest(shB, { draft: draft(40), confirm: true }, { idempotencyKey: key() });
    const offer = pendingJob(e, meera);
    expect(offer.buffer).toBe(2);
    e.respond(meera, offer.id, 'accept', { idempotencyKey: key() });
    const before = e.board(hub).trips[0];
    const cur = e.board(shB).requests[0];
    e.submitRequest(shB, { requestId: r.id, draft: draft(42), confirm: true }, { idempotencyKey: key(), expectedVersion: cur.version });
    const after = e.board(hub).trips[0];
    expect(after.routeRevision).toBe(before.routeRevision);
    expect(after.core).toBe(42);
    expect(after.buffer).toBe(0);
    expect(after.reserved).toBe(42);
    invariantOk(e);
  });

  it('rejects an edit against a stale version with 409', () => {
    const { e } = setup();
    const r = e.submitRequest(shA, { draft: draft(20), confirm: true }, { idempotencyKey: key() });
    expect(() => e.submitRequest(shA, { requestId: r.id, draft: draft(25), confirm: true }, { idempotencyKey: key(), expectedVersion: r.version - 1 })).toThrow(ApiError);
  });
});

describe('Workflow B: surplus during a trip', () => {
  function cutAfterPickup() {
    const s = setup();
    const { tripId, requestId } = dispatchAndLoad(s.e, shA, asha, 30);
    s.e.advance(asha, tripId, { idempotencyKey: key() }); // mid-route
    const cur = s.e.board(shA).requests.find((r) => r.id === requestId)!;
    s.e.submitRequest(shA, { requestId, draft: draft(5), confirm: true }, { idempotencyKey: key(), expectedVersion: cur.version });
    return { ...s, tripId, requestId };
  }

  it('A cuts 30 → 5: keeps 5, frees 25, quotes a five-minute detour to B only', () => {
    const { e } = cutAfterPickup();
    expect(e.board(hub).lots[0].unallocated).toBe(25);
    const opps = e.surplusFor(shB);
    expect(opps).toHaveLength(1);
    expect(opps[0].detourMinutes).toBe(5);
    expect(e.surplusFor(shC)).toHaveLength(0);
    invariantOk(e);
  });

  it('B claims 15, volunteer accepts: A 5, B 15, hub return 10', () => {
    const { e, tripId } = cutAfterPickup();
    const opp = e.surplusFor(shB)[0];
    const offer = e.claimSurplus(shB, { lotId: opp.lotId, quantity: 15, fallbackOptIn: false }, { idempotencyKey: key() });
    expect(e.board(shB).offers[0].status).toBe('PENDING');
    e.respond(asha, offer.id, 'accept', { idempotencyKey: key() });
    driveAndDrop(e, asha, tripId); // A
    driveAndDrop(e, asha, tripId); // B
    const t = e.board(hub).trips.find((x) => x.id === tripId)!;
    expect(t.stops.filter((s) => s.kind === 'drop').map((s) => s.actual)).toEqual([5, 15]);
    expect(t.custody).toBe(10);
    arrive(e, asha, tripId);
    e.checkin(hub, { tripId, quantity: 10 }, { idempotencyKey: key() });
    const b = e.board(hub);
    expect(b.trips.find((x) => x.id === tripId)!.returned).toBe(10);
    expect(b.inventory.delivered).toBe(20);
    invariantOk(e);
  });

  it('with no takers all 25 surplus return to the hub', () => {
    const { e, tripId } = cutAfterPickup();
    driveAndDrop(e, asha, tripId);
    arrive(e, asha, tripId);
    e.checkin(hub, { tripId, quantity: 25 }, { idempotencyKey: key() });
    expect(e.board(hub).trips[0].returned).toBe(25);
    invariantOk(e);
  });

  it('declined detour with fallback creates exactly one 15-blanket request and does not restock early', () => {
    const { e } = cutAfterPickup();
    const opp = e.surplusFor(shB)[0];
    const offer = e.claimSurplus(shB, { lotId: opp.lotId, quantity: 15, fallbackOptIn: true }, { idempotencyKey: key() });
    const freeBefore = e.board(hub).inventory.free;
    e.respond(asha, offer.id, 'decline', { idempotencyKey: 'dup' });
    expect(() => e.respond(asha, offer.id, 'decline', { idempotencyKey: 'dup2' })).toThrow(/already declined/);
    e.tick();
    e.tick();
    const fb = e.board(hub).requests.filter((r) => r.source === 'fallback');
    expect(fb).toHaveLength(1);
    expect(fb[0].quantity).toBe(15);
    expect(fb[0].delivered).toBe(0);
    // The 25 are still on the vehicle; hub free stock only moved for any new dispatch hold.
    expect(e.board(hub).inventory.onVehicles).toBe(30 - 0);
    expect(e.board(hub).inventory.free + e.board(hub).inventory.held).toBe(freeBefore);
    invariantOk(e);
  });

  it('expired detour with fallback also creates exactly one request', () => {
    const { e, clock } = cutAfterPickup();
    const opp = e.surplusFor(shB)[0];
    e.claimSurplus(shB, { lotId: opp.lotId, quantity: 15, fallbackOptIn: true }, { idempotencyKey: key() });
    clock.advance(3 * MIN);
    e.tick();
    e.tick();
    expect(e.board(hub).requests.filter((r) => r.source === 'fallback')).toHaveLength(1);
    expect(e.board(hub).offers.find((o) => o.kind === 'detour')!.status).toBe('EXPIRED');
  });

  it('A increasing after pickup uses onboard surplus, then queues the rest separately', () => {
    const { e, requestId } = cutAfterPickup();
    const cur = e.board(shA).requests.find((r) => r.id === requestId)!;
    e.submitRequest(shA, { requestId, draft: draft(40), confirm: true }, { idempotencyKey: key(), expectedVersion: cur.version });
    const reqs = e.board(shA).requests;
    expect(reqs.find((r) => r.id === requestId)!.committed).toBe(30);
    expect(reqs.filter((r) => r.id !== requestId && r.status !== 'CANCELLED').map((r) => [r.quantity, r.netNeed])).toEqual([[10, 10]]);
    invariantOk(e);
  });
});

describe('Race conditions', () => {
  it('parallel claims: only one shelter holds the lot', () => {
    const { e, clock } = setup({ detourMaxMinutes: 60 });
    const { tripId, requestId } = dispatchAndLoad(e, shA, asha, 30);
    clock.advance(0);
    const cur = e.board(shA).requests.find((r) => r.id === requestId)!;
    e.submitRequest(shA, { requestId, draft: draft(5), confirm: true }, { idempotencyKey: key(), expectedVersion: cur.version });
    const lotId = e.board(hub).lots[0].id;
    void tripId;
    const results = [shB, shC].map((s) => {
      try {
        e.claimSurplus(s, { lotId, quantity: 15, fallbackOptIn: false }, { idempotencyKey: key() });
        return 'won';
      } catch (err) {
        return (err as ApiError).code;
      }
    });
    expect(results).toEqual(['won', 'LOT_HELD']);
    expect(e.board(hub).lots[0].held).toBe(15);
    expect(e.board(hub).lots[0].unallocated).toBe(10);
  });

  it('accept at exactly expiresAt loses to expiry; one terminal outcome', () => {
    const { e, clock } = setup();
    e.submitRequest(shA, { draft: draft(20), confirm: true }, { idempotencyKey: key() });
    const o = pendingJob(e, asha);
    clock.advance(o.expiresAt - T0);
    expect(() => e.respond(asha, o.id, 'accept', { idempotencyKey: key() })).toThrow(/expired/);
    const after = e.board(hub).offers.find((x) => x.id === o.id)!;
    expect(after.status).toBe('EXPIRED');
    expect(e.board(hub).trips).toHaveLength(0);
  });

  it('accept one millisecond before expiry wins; later expiry is a no-op', () => {
    const { e, clock } = setup();
    e.submitRequest(shA, { draft: draft(20), confirm: true }, { idempotencyKey: key() });
    const o = pendingJob(e, asha);
    clock.advance(o.expiresAt - T0 - 1);
    e.respond(asha, o.id, 'accept', { idempotencyKey: key() });
    clock.advance(10);
    e.tick();
    expect(e.board(hub).offers.find((x) => x.id === o.id)!.status).toBe('ACCEPTED');
    expect(e.board(hub).trips).toHaveLength(1);
  });

  it('stale route delivery is rejected', () => {
    const { e } = setup();
    const { tripId } = dispatchAndLoad(e, shA, asha, 30);
    e.advance(asha, tripId, { idempotencyKey: key() });
    e.advance(asha, tripId, { idempotencyKey: key() });
    const t = e.board(asha).trips[0];
    expect(() => e.confirmDropoff(asha, { tripId, stopId: t.stops[t.nextStop].id, accepted: 30, routeRevision: t.routeRevision - 1 }, { idempotencyKey: key() })).toThrow(/route changed/i);
  });

  it('duplicate taps return the original result and count once', () => {
    const { e } = setup();
    const { tripId } = dispatchAndLoad(e, shA, asha, 30);
    e.advance(asha, tripId, { idempotencyKey: key() });
    e.advance(asha, tripId, { idempotencyKey: key() });
    const t = e.board(asha).trips[0];
    const input = { tripId, stopId: t.stops[t.nextStop].id, accepted: 30, routeRevision: t.routeRevision };
    e.confirmDropoff(asha, input, { idempotencyKey: 'tap' });
    e.confirmDropoff(asha, input, { idempotencyKey: 'tap' });
    expect(e.board(hub).inventory.delivered).toBe(30);
    invariantOk(e);
  });

  it('pickup after an expired confirmation requires reconfirmation', () => {
    const { e, clock } = setup();
    const r = e.submitRequest(shA, { draft: draft(20), confirm: true }, { idempotencyKey: key() });
    e.respond(asha, pendingJob(e, asha).id, 'accept', { idempotencyKey: key() });
    const trip = e.board(asha).trips[0];
    e.advance(asha, trip.id, { idempotencyKey: key() });
    e.advance(asha, trip.id, { idempotencyKey: key() });
    clock.advance(121 * MIN);
    expect(() => e.checkout(hub, { tripId: trip.id, quantity: 20, expectedRouteRevision: 1 }, { idempotencyKey: key() })).toThrow(/reconfirm/);
    const cur = e.board(shA).requests.find((x) => x.id === r.id)!;
    expect(cur.status).toBe('NEEDS_RECONFIRM');
    e.reconfirm(shA, r.id, { idempotencyKey: key(), expectedVersion: cur.version });
    e.checkout(hub, { tripId: trip.id, quantity: 20, expectedRouteRevision: 1 }, { idempotencyKey: key() });
    expect(e.board(hub).trips[0].status).toBe('LOADED');
  });

  it('bulk: loading needs contact confirmation; a bulk cut is never broadcast', () => {
    const { e } = setup();
    const r = e.submitRequest(shA, { draft: draft(120), confirm: true }, { idempotencyKey: key() });
    e.respond(zoya, pendingJob(e, zoya).id, 'accept', { idempotencyKey: key() });
    const trip = e.board(zoya).trips[0];
    e.advance(zoya, trip.id, { idempotencyKey: key() });
    e.advance(zoya, trip.id, { idempotencyKey: key() });
    expect(() => e.checkout(hub, { tripId: trip.id, quantity: 120, expectedRouteRevision: 1 }, { idempotencyKey: key() })).toThrow(/receiving contact/);
    e.checkout(hub, { tripId: trip.id, quantity: 120, expectedRouteRevision: 1, bulkContactConfirmed: true }, { idempotencyKey: key() });
    const cur = e.board(shA).requests.find((x) => x.id === r.id)!;
    e.submitRequest(shA, { requestId: r.id, draft: draft(10), confirm: true }, { idempotencyKey: key(), expectedVersion: cur.version });
    expect(e.board(hub).lots[0].bulkReview).toBe(true);
    expect(e.surplusFor(shB)).toHaveLength(0);
    expect(e.board(hub).requests.find((x) => x.id === r.id)!.bulkReview).toBeTruthy();
    invariantOk(e);
  });

  it('read roles only see their own records', () => {
    const { e } = setup();
    e.submitRequest(shA, { draft: draft(10), confirm: true }, { idempotencyKey: key() });
    e.submitRequest(shC, { draft: draft(10), confirm: true }, { idempotencyKey: key() });
    expect(e.board(shA).requests.every((r) => r.shelterId === 'sh-a')).toBe(true);
    expect(e.board(meera).offers.every((o) => o.volunteerId === 'v-meera')).toBe(true);
  });
});
