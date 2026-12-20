import { describe, expect, it } from 'vitest';
import sample from '../../backend/demo/board.example.json';
import { actorFrom, detourOfferId, jobOfferId, offerPath, stopOfferId, toAudit, toBoard, type RawBoard, type RawOffer, type RawRequest, type RawTrip } from './awsAdapter';

const base = sample as unknown as RawBoard;
const now = base.serverTime;
const sec = Math.floor(now / 1000);
const iso = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
const hub = actorFrom('hub', 'hub-a', 'Kamla Nagar');
const T = '11111111-1111-4111-8111-111111111111';
const R = '22222222-2222-4222-8222-222222222222';
const R2 = '33333333-3333-4333-8333-333333333333';
const O = '44444444-4444-4444-8444-444444444444';

const request = (x: Partial<RawRequest> = {}): RawRequest => ({ requestId: R, shelterId: 'shelter-a', blanketsNeeded: 30, blanketsOnHand: 0, incomingDeliveries: [], neededBy: iso(180), receivingStartsAt: iso(0), receivingEndsAt: iso(180), shortage: 30, status: 'assigned', version: 3, confirmedAt: sec, tripId: T, hubId: 'hub-a', volunteerId: 'volunteer-a', autoDispatch: true, ...x });
const trip = (x: Partial<RawTrip> = {}): RawTrip => ({ tripId: T, requestId: R, shelterId: 'shelter-a', hubId: 'hub-a', volunteerId: 'volunteer-a', reservedQuantity: 30, status: 'reserved', jobStatus: 'accepted', jobExpiresAt: sec + 100, decidedAt: sec, version: 2, ...x });
const offer = (x: Partial<RawOffer> = {}): RawOffer => ({ offerId: O, tripId: T, shelterId: 'shelter-b', targetRequestId: R2, quantity: 15, remainingQuantity: 15, requeueOnFailure: false, status: 'pending', addedMinutes: 4, expiresAt: sec + 170, position: { x: 9, y: 9 }, version: 1, ...x });
const onRoad = (x: Partial<RawTrip> = {}) => trip({ status: 'out_for_delivery', pickedUpQuantity: 30, onBoardQuantity: 30, deliveredQuantity: 0, legStartedAt: sec, ...x });
const board = (x: Partial<RawBoard>) => toBoard({ ...base, ...x }, hub);

describe('AWS adapter', () => {
  it('reads the published sample board', () => {
    const b = toBoard(base, hub);
    expect([b.hubs.length, b.shelters.length, b.volunteers.length]).toEqual([4, 8, 10]);
    expect(b.areaName).toContain('Delhi');
    expect(b.places.every((p) => p.x > 0 && p.x < 1000 && p.y > 0)).toBe(true);
    expect(b.invariant).toMatchObject({ ok: true, hub: 300 });
  });

  it('copes with older demo data that has no names or coordinates', () => {
    const strip = <X extends object>(x: X) => ({ ...x, name: undefined, latitudeE6: undefined, longitudeE6: undefined });
    const b = toBoard({ ...base, hubs: base.hubs.map(strip), shelters: base.shelters.map(strip), volunteers: base.volunteers.map(strip) }, hub);
    expect(b.hubs[0].name).toBe('Hub A (main)');
    expect(b.places.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);
  });

  it('turns a held trip into a job offer, not a trip', () => {
    const b = board({ requests: [request({ status: 'awaiting_acceptance' })], trips: [trip({ status: 'awaiting_acceptance', jobStatus: 'pending' })] });
    expect(b.trips).toHaveLength(0);
    expect(b.offers[0]).toMatchObject({ id: jobOfferId(T), status: 'PENDING', quantity: 30, expiresAt: (sec + 100) * 1000 });
    expect(b.volunteers.find((v) => v.id === 'volunteer-a')!.state).toBe('offered');
    expect(b.requests[0].status).toBe('MATCHING');
  });

  it('shows one offer to every driver who tied, until one takes it', () => {
    const both = { askedVolunteerIds: ['volunteer-a', 'volunteer-e'] };
    const state = (b: ReturnType<typeof board>, id: string) => b.volunteers.find((v) => v.id === id)!.state;
    const held = { status: 'awaiting_acceptance', jobStatus: 'pending', ...both };
    const open = board({ requests: [request({ status: 'awaiting_acceptance' })], trips: [trip(held)] });
    expect(open.offers).toHaveLength(1);
    expect(open.offers[0]).toMatchObject({ askedIds: both.askedVolunteerIds });
    expect([state(open, 'volunteer-a'), state(open, 'volunteer-e')]).toEqual(['offered', 'offered']);
    const one = board({ requests: [request({ status: 'awaiting_acceptance' })], trips: [trip({ ...held, volunteerId: 'volunteer-e', declinedVolunteerIds: ['volunteer-a'] })] });
    expect(one.offers[0]).toMatchObject({ volunteerId: 'volunteer-e', askedIds: ['volunteer-e'] });
    expect(state(one, 'volunteer-a')).not.toBe('offered');
    const taken = board({ requests: [request({ volunteerId: 'volunteer-e' })], trips: [trip({ volunteerId: 'volunteer-e', ...both })] });
    expect([state(taken, 'volunteer-a') === 'on_trip', state(taken, 'volunteer-e')]).toEqual([false, 'on_trip']);
  });

  it('blocks loading once the confirmation is older than 15 minutes', () => {
    const b = board({ requests: [request({ confirmedAt: sec - 16 * 60 })], trips: [trip()] });
    expect(b.requests[0].status).toBe('NEEDS_RECONFIRM');
  });

  it('shows 25 spare after a 30 to 5 cut on the road, less what is held', () => {
    const requests = [request({ status: 'out_for_delivery', blanketsNeeded: 5, shortage: 5 })];
    expect(board({ requests, trips: [onRoad()] }).lots[0]).toMatchObject({ unallocated: 25, held: 0 });
    const held = board({ requests, trips: [onRoad({ activeOfferId: O })], offers: [offer()] });
    expect(held.lots[0]).toMatchObject({ unallocated: 10, held: 15 });
    expect(held.trips[0].stops.map((s) => [s.kind, s.allocated])).toEqual([['pickup', 30], ['drop', 5], ['return', 25]]);
  });

  it('adds an accepted detour after the first drop and sends the rest home', () => {
    const b = board({
      requests: [request({ status: 'delivered', blanketsNeeded: 5, shortage: 0, blanketsDelivered: 5 }), request({ requestId: R2, shelterId: 'shelter-b', status: 'detour_assigned', shortage: 15, blanketsNeeded: 15, tripId: undefined, activeOfferId: O })],
      trips: [onRoad({ onBoardQuantity: 25, deliveredQuantity: 5, detourReservedQuantity: 15, activeOfferId: O })],
      offers: [offer({ status: 'accepted', decidedAt: sec })],
    });
    const t = b.trips[0];
    expect(t.stops.map((s) => [s.kind, s.status, s.allocated])).toEqual([['pickup', 'done', 30], ['drop', 'done', 5], ['drop', 'pending', 15], ['return', 'pending', 10]]);
    expect(stopOfferId(t.stops[t.nextStop].id)).toBe(O);
    expect(b.requests.find((r) => r.id === R2)).toMatchObject({ source: 'surplus', status: 'IN_TRANSIT', committed: 15, locked: true });
  });

  it('fetches blankets from a nearby shelter before or after the drop, depending on room', () => {
    const route = (r: Partial<RawRequest>, t: Partial<RawTrip>) => {
      const b = board({ requests: [request({ status: 'out_for_delivery', blanketsNeeded: 40, shortage: 40, urgent: true, ...r })], trips: [onRoad(t)] });
      return { stops: b.trips[0].stops.map((s) => [s.kind, s.status, s.allocated]), next: b.trips[0].stops[b.trips[0].nextStop]?.kind, r: b.requests[0], ok: b.invariant };
    };
    const help = (status: 'to_collect' | 'collected' | 'delivered') => [{ helpId: O, shelterId: 'shelter-b', quantity: 10, status }];
    const asked = route({}, {});
    expect(asked.r).toMatchObject({ urgent: true, quantity: 40, committed: 30 });
    // volunteer-a carries 30, so the vehicle is full.
    expect(route({}, { helps: help('to_collect') }).stops).toEqual([['pickup', 'done', 30], ['drop', 'pending', 30], ['collect', 'pending', 10], ['drop', 'pending', 10], ['return', 'pending', 0]]);
    expect(route({}, { volunteerId: 'volunteer-c', helps: help('to_collect') }).stops).toEqual([['pickup', 'done', 30], ['collect', 'pending', 10], ['drop', 'pending', 40], ['return', 'pending', 0]]);
    const dropped = route({ status: 'partially_delivered', shortage: 10, blanketsDelivered: 30 }, { onBoardQuantity: 0, deliveredQuantity: 30, helps: help('to_collect') });
    expect(dropped.next).toBe('collect');
    expect(dropped.r).toMatchObject({ status: 'IN_TRANSIT', committed: 10, delivered: 30 });
    const collected = route({ status: 'partially_delivered', shortage: 10, blanketsDelivered: 30 }, { onBoardQuantity: 10, deliveredQuantity: 30, collectedQuantity: 10, helps: help('collected') });
    expect(collected.stops).toEqual([['pickup', 'done', 30], ['drop', 'done', 30], ['collect', 'done', 10], ['drop', 'pending', 10], ['return', 'pending', 0]]);
    const done = route({ status: 'delivered', shortage: 0, blanketsDelivered: 40 }, { onBoardQuantity: 0, deliveredQuantity: 40, collectedQuantity: 10, helps: help('delivered') });
    expect(done.next).toBe('return');
    expect(done.r).toMatchObject({ status: 'DELIVERED', urgent: false });
  });

  it('hides an abandoned claim but keeps one the shelter opted to keep', () => {
    const claim = (status: string) => request({ requestId: R2, shelterId: 'shelter-b', status, tripId: undefined, hubId: undefined, volunteerId: undefined });
    expect(board({ requests: [claim('detour_unassigned')], trips: [onRoad()], offers: [offer({ status: 'declined' })] }).requests).toHaveLength(0);
    const kept = board({ requests: [claim('pending_dispatch')], trips: [onRoad()], offers: [offer({ status: 'declined', requeueOnFailure: true })] });
    expect(kept.requests[0]).toMatchObject({ source: 'fallback', status: 'QUEUED' });
  });

  it('flags blankets that do not add up', () => {
    const b = board({ requests: [request({ status: 'delivered', shortage: 0, blanketsDelivered: 5 })], trips: [onRoad({ status: 'completed', onBoardQuantity: 0, deliveredQuantity: 5, returnedQuantity: 20 })] });
    expect(b.invariant.ok).toBe(false);
  });

  it('builds the route for each kind of answer', () => {
    expect(offerPath(jobOfferId(T), 'accept')).toBe(`/trips/${T}/accept`);
    expect(offerPath(detourOfferId(T, O), 'decline')).toBe(`/trips/${T}/offers/${O}/decline`);
  });

  it('marks refused calls in the activity log as conflicts', () => {
    const log = toAudit([{ eventId: 'e', at: sec, actor: { role: 'hub', entityId: 'hub-a' }, action: 'POST /trips/{tripId}/hub-check-in', httpStatus: 409, tripId: T }], board({}));
    expect(log[0]).toMatchObject({ outcome: 'conflict', actorName: 'Kamla Nagar (main)', at: sec * 1000 });
  });
});
