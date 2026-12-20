/**
 * In-memory mock of the Blankit backend.
 *
 * Each public command runs to completion synchronously, which stands in for one
 * DynamoDB TransactWriteItems call: either every write in it lands or none do.
 * Conditions the real backend expresses as ConditionExpressions are checked
 * first and throw ApiError(409) without mutating anything. The audit entry for
 * each command describes the write the backend is expected to perform.
 */
import {
  ApiError,
  type Actor,
  type AuditEntry,
  type BlanketRequest,
  type Board,
  type CandidateReason,
  type CommandMeta,
  type Config,
  type DetourOffer,
  type HubInventory,
  type JobOffer,
  type Offer,
  type Place,
  type Point,
  type RequestDraft,
  type Shelter,
  type SurplusLot,
  type SurplusOpportunity,
  type Trip,
  type TripStop,
  type Volunteer,
} from '../api/types';
import { REGIONS } from '../map/regions';
import { ACTORS, DEFAULT_CONFIG, HUB, INITIAL_STOCK, SHELTERS, SHELTER_PLACES, seedVolunteers, travelMinutes } from './seed';

const MIN = 60_000;

export interface EngineOptions {
  now?: () => number;
  config?: Partial<Config>;
}

interface State {
  config: Config;
  inventory: Omit<HubInventory, 'onVehicles' | 'delivered' | 'returnedToday'> & { returnedToday: number };
  requests: BlanketRequest[];
  volunteers: Volunteer[];
  trips: Trip[];
  offers: Offer[];
  lots: SurplusLot[];
  audit: AuditEntry[];
  declined: Record<string, string[]>; // requestId -> volunteerIds that declined/expired
  receipts: Map<string, { ok: true; value: unknown } | { ok: false; error: ApiError }>;
  seq: number;
}

const clone = <T>(v: T): T => structuredClone(v);

export class Engine {
  private s!: State;
  readonly now: () => number;
  private clockOffset = 0;
  private baseNow: () => number;

  constructor(opts: EngineOptions = {}) {
    this.baseNow = opts.now ?? (() => Date.now());
    this.now = () => this.baseNow() + this.clockOffset;
    this.reset(opts.config);
  }

  /* ------------------------------------------------------------------ */
  /* Setup and demo controls                                             */
  /* ------------------------------------------------------------------ */

  reset(config?: Partial<Config>) {
    const now = this.now();
    this.s = {
      config: { ...DEFAULT_CONFIG, ...config },
      inventory: { item: 'blanket', initial: INITIAL_STOCK, adjustments: 0, free: INITIAL_STOCK, held: 0, reserved: 0, returnedToday: 0 },
      requests: [],
      volunteers: seedVolunteers(now),
      trips: [],
      offers: [],
      lots: [],
      audit: [],
      declined: {},
      receipts: new Map(),
      seq: 1,
    };
    this.log(SYSTEM, 'seed', `Seeded hub with ${INITIAL_STOCK} blankets, 3 shelters, 6 volunteers`, 'system', undefined, 'BatchWriteItem: seed actors, Hub#blanket, Volunteer×6');
  }

  /** Server-side test clock (mock only). Never exposed by the real API. */
  advanceClock(ms: number) {
    this.clockOffset += ms;
    this.tick();
  }

  get config() {
    return this.s.config;
  }

  /** Snapshot for persistence (mock only: lets several browser tabs share one fake server). */
  exportState(): string {
    return JSON.stringify({ ...this.s, receipts: [...this.s.receipts.entries()].map(([k, v]) => [k, v.ok ? v : { ok: false, error: { status: v.error.status, code: v.error.code, message: v.error.message } }]), clockOffset: this.clockOffset });
  }

  importState(json: string) {
    const raw = JSON.parse(json);
    this.clockOffset = raw.clockOffset ?? 0;
    delete raw.clockOffset;
    raw.receipts = new Map((raw.receipts as [string, { ok: boolean; value?: unknown; error?: ConstructorParameters<typeof ApiError>[0] }][]).map(([k, v]) => [k, v.ok ? { ok: true, value: v.value } : { ok: false, error: new ApiError(v.error!) }]));
    this.s = raw as State;
  }

  /* ------------------------------------------------------------------ */
  /* Reads                                                                */
  /* ------------------------------------------------------------------ */

  board(actor: Actor): Board {
    this.tick();
    const s = this.s;
    const trips = s.trips;
    const onVehicles = trips.reduce((n, t) => n + t.custody, 0);
    const delivered = s.requests.reduce((n, r) => n + r.delivered, 0);
    const hub = s.inventory.free + s.inventory.held + s.inventory.reserved;
    const expected = s.inventory.initial + s.inventory.adjustments;
    const full: Board = {
      serverTime: this.now(),
      config: clone(s.config),
      region: 'bhopal',
      areaName: REGIONS.bhopal.title,
      hub: HUB,
      hubs: [HUB],
      shelves: [{ hubId: HUB.id, name: HUB.name, main: true, stock: hub, max: Math.max(expected, hub), inTransit: onVehicles, delivered }],
      asks: [],
      places: [HUB, ...SHELTER_PLACES],
      shelters: SHELTERS,
      inventory: { ...s.inventory, onVehicles, delivered },
      requests: clone(s.requests.map((r) => this.withDerived(r))),
      volunteers: clone(s.volunteers.map((v) => ({ ...v, state: this.volunteerState(v) }))),
      trips: clone(trips),
      offers: clone(s.offers),
      lots: clone(s.lots),
      audit: clone(s.audit.slice(-200)),
      invariant: { ok: hub + onVehicles + delivered === expected, hub, onVehicles, delivered, expected },
    };
    return this.scope(full, actor);
  }

  /** Read roles see only their authorized records. */
  private scope(b: Board, actor: Actor): Board {
    if (actor.role === 'hub') return b;
    if (actor.role === 'shelter') {
      const sid = actor.shelterId!;
      const tripIds = new Set(b.trips.filter((t) => t.stops.some((st) => st.shelterId === sid)).map((t) => t.id));
      return {
        ...b,
        requests: b.requests.filter((r) => r.shelterId === sid),
        offers: b.offers.filter((o) => o.shelterId === sid),
        trips: b.trips.filter((t) => tripIds.has(t.id)),
        lots: [],
        audit: b.audit.filter((a) => a.actorId === actor.id || (a.entity && b.requests.some((r) => r.shelterId === sid && a.entity === r.id))),
      };
    }
    const vid = actor.volunteerId!;
    return {
      ...b,
      offers: b.offers.filter((o) => o.volunteerId === vid),
      trips: b.trips.filter((t) => t.volunteerId === vid),
      lots: b.lots.filter((l) => b.trips.some((t) => t.id === l.tripId && t.volunteerId === vid)),
      requests: b.requests.filter((r) => b.trips.some((t) => t.volunteerId === vid && t.stops.some((st) => st.requestId === r.id)) || b.offers.some((o) => o.volunteerId === vid && o.kind === 'job' && o.requestId === r.id)),
      audit: b.audit.filter((a) => a.actorId === actor.id),
    };
  }

  /** Surplus popups for one shelter. Only verified shelters on viable routes with an open window. */
  surplusFor(actor: Actor): SurplusOpportunity[] {
    this.tick();
    if (actor.role !== 'shelter') return [];
    const sid = actor.shelterId!;
    const now = this.now();
    const out: SurplusOpportunity[] = [];
    for (const lot of this.s.lots) {
      if (lot.status !== 'OPEN' || lot.bulkReview || lot.unallocated <= 0 || now >= lot.publishUntil) continue;
      const trip = this.trip(lot.tripId);
      if (trip.status !== 'LOADED' && trip.status !== 'RETURNING') continue;
      if (trip.stops.some((st) => st.shelterId === sid && st.status === 'pending')) continue;
      const v = this.detourQuote(trip, sid);
      if (!v.viable) continue;
      out.push({ lotId: lot.id, tripId: trip.id, shelterId: sid, available: lot.unallocated, detourMinutes: v.detour, publishUntil: lot.publishUntil, volunteerName: this.vol(trip.volunteerId).name });
    }
    return out;
  }

  actors() {
    return ACTORS;
  }

  /* ------------------------------------------------------------------ */
  /* Shelter commands                                                     */
  /* ------------------------------------------------------------------ */

  /** Create or update a request and explicitly confirm quantity + receiving window. */
  submitRequest(actor: Actor, input: { requestId?: string; draft: RequestDraft; confirm: boolean }, meta: CommandMeta): BlanketRequest {
    return this.command(actor, 'submitRequest', meta, () => {
      this.requireRole(actor, 'shelter');
      const now = this.now();
      const d = input.draft;
      for (const [k, v] of Object.entries({ target: d.target, onHand: d.onHand, externalInbound: d.externalInbound })) {
        if (!Number.isInteger(v) || v < 0) throw new ApiError({ status: 422, code: 'INVALID_COUNT', message: `${k} must be a whole number, 0 or more.` });
      }
      if (d.window.end <= d.window.start) throw new ApiError({ status: 422, code: 'INVALID_WINDOW', message: 'Receiving window must end after it starts.' });
      if (d.window.end <= now) throw new ApiError({ status: 422, code: 'WINDOW_PAST', message: 'Receiving window has already closed.' });

      if (!input.requestId) {
        const r: BlanketRequest = {
          id: this.id('req'),
          shelterId: actor.shelterId!,
          version: 1,
          status: 'DRAFT',
          source: 'regular',
          target: d.target,
          onHand: d.onHand,
          externalInbound: d.externalInbound,
          systemInbound: 0,
          netNeed: 0,
          quantity: 0,
          committed: 0,
          delivered: 0,
          window: { ...d.window },
          bulk: false,
          bulkContactConfirmed: false,
          createdAt: now,
          updatedAt: now,
        };
        this.recompute(r);
        if (r.netNeed === 0) throw new ApiError({ status: 422, code: 'NO_NEED', message: 'Nothing to send: stock on hand and inbound already cover the target.' });
        r.quantity = r.netNeed;
        r.bulk = r.quantity >= this.s.config.bulkThreshold;
        if (input.confirm) this.confirm(r, now);
        this.s.requests.push(r);
        this.log(actor, 'submitRequest', `${this.shelterName(r.shelterId)} ${input.confirm ? 'confirmed' : 'drafted'} need of ${r.quantity} (${r.target} − ${r.onHand} on hand − ${r.externalInbound + r.systemInbound} inbound)`, 'ok', r.id, `PutItem Request#${r.id} v1 (attribute_not_exists(pk))`);
        this.match();
        return this.withDerived(r);
      }

      const r = this.req(input.requestId);
      if (r.shelterId !== actor.shelterId) throw forbidden();
      this.expectVersion(r, meta);
      if (r.status === 'CANCELLED' || r.status === 'DELIVERED' || r.status === 'PARTIAL' || r.delivered > 0) throw new ApiError({ status: 409, code: 'REQUEST_CLOSED', message: 'This request is closed. Start a new one.', current: this.withDerived(r) });
      const before = r.quantity;
      r.target = d.target;
      r.onHand = d.onHand;
      r.externalInbound = d.externalInbound;
      r.window = { ...d.window };
      this.recompute(r);
      // This request's own units on the road are the delivery, not inbound, so need is computed without them.
      const newQty = r.netNeed;
      this.bump(r, now);
      if (input.confirm) this.confirm(r, now);
      if (newQty !== before) this.changeQuantity(actor, r, newQty);
      else this.log(actor, 'submitRequest', `${this.shelterName(r.shelterId)} reconfirmed ${r.quantity} and window`, 'ok', r.id, `UpdateItem Request#${r.id} v${r.version - 1}→v${r.version} (cond: version = :expected)`);
      this.match();
      return this.withDerived(r);
    });
  }

  reconfirm(actor: Actor, requestId: string, meta: CommandMeta): BlanketRequest {
    return this.command(actor, 'reconfirm', meta, () => {
      this.requireRole(actor, 'shelter');
      const r = this.req(requestId);
      if (r.shelterId !== actor.shelterId) throw forbidden();
      this.expectVersion(r, meta);
      const now = this.now();
      if (r.window.end <= now) throw new ApiError({ status: 422, code: 'WINDOW_PAST', message: 'Receiving window has closed. Update the window before confirming.' });
      this.bump(r, now);
      this.confirm(r, now);
      if (r.status === 'NEEDS_RECONFIRM') r.status = r.committed > 0 ? this.activeStatus(r) : 'QUEUED';
      this.log(actor, 'reconfirm', `${this.shelterName(r.shelterId)} reconfirmed ${r.quantity} blankets`, 'ok', r.id, `UpdateItem Request#${r.id} confirmationExpiresAt (cond: version = :expected)`);
      this.match();
      return this.withDerived(r);
    });
  }

  cancelRequest(actor: Actor, requestId: string, meta: CommandMeta): BlanketRequest {
    return this.command(actor, 'cancelRequest', meta, () => {
      this.requireRole(actor, 'shelter');
      const r = this.req(requestId);
      if (r.shelterId !== actor.shelterId) throw forbidden();
      this.expectVersion(r, meta);
      this.bump(r, this.now());
      this.changeQuantity(actor, r, r.delivered);
      if (r.committed === 0) r.status = r.delivered > 0 ? 'PARTIAL' : 'CANCELLED';
      return this.withDerived(r);
    });
  }

  /** Shelter claims an exact amount of on-vehicle surplus. Single winner per lot. */
  claimSurplus(actor: Actor, input: { lotId: string; quantity: number; fallbackOptIn: boolean }, meta: CommandMeta): DetourOffer {
    return this.command(actor, 'claimSurplus', meta, () => {
      this.requireRole(actor, 'shelter');
      const lot = this.lot(input.lotId);
      const now = this.now();
      const q = input.quantity;
      if (!Number.isInteger(q) || q <= 0) throw new ApiError({ status: 422, code: 'INVALID_COUNT', message: 'Choose at least 1 blanket.' });
      if (lot.status !== 'OPEN' || lot.held > 0) {
        this.log(actor, 'claimSurplus', `${this.shelterName(actor.shelterId!)} claim lost: lot already held by another shelter`, 'conflict', lot.id, `ConditionalCheckFailed: Lot#${lot.id} held = 0`);
        throw new ApiError({ status: 409, code: 'LOT_HELD', message: 'Another shelter claimed this surplus first.', current: clone(lot) });
      }
      if (now >= lot.publishUntil) throw new ApiError({ status: 409, code: 'LOT_CLOSED', message: 'This spare stock is no longer on offer.' });
      if (q > lot.unallocated) throw new ApiError({ status: 409, code: 'INSUFFICIENT_SURPLUS', message: `Only ${lot.unallocated} spare blankets are on the vehicle.`, current: clone(lot) });
      const trip = this.trip(lot.tripId);
      if (lot.bulkReview) throw new ApiError({ status: 409, code: 'BULK_REVIEW', message: 'This load is under review and returns to the hub.' });
      if (trip.stops.some((st) => st.shelterId === actor.shelterId && st.status === 'pending')) throw new ApiError({ status: 409, code: 'ALREADY_ON_ROUTE', message: 'This vehicle is already coming to you. Change your request instead.' });
      const quote = this.detourQuote(trip, actor.shelterId!);
      if (!quote.viable) throw new ApiError({ status: 409, code: 'NOT_VIABLE', message: 'The volunteer has moved past the point where this detour makes sense.' });

      lot.unallocated -= q;
      lot.held = q;
      lot.status = 'HELD';
      const offer: DetourOffer = {
        id: this.id('dof'),
        kind: 'detour',
        version: 1,
        status: 'PENDING',
        lotId: lot.id,
        tripId: trip.id,
        volunteerId: trip.volunteerId,
        shelterId: actor.shelterId!,
        quantity: q,
        fallbackOptIn: input.fallbackOptIn,
        detourMinutes: quote.detour,
        baselineMinutes: quote.baseline,
        viaMinutes: quote.via,
        routeRevisionAtIssue: trip.routeRevision,
        issuedAt: now,
        expiresAt: now + this.s.config.detourOfferSeconds * 1000,
      };
      this.s.offers.push(offer);
      this.log(actor, 'claimSurplus', `${this.shelterName(offer.shelterId)} claimed ${q} of ${q + lot.unallocated} spare on ${this.vol(trip.volunteerId).name}'s trip · awaiting volunteer`, 'ok', offer.id, `TransactWriteItems: Lot#${lot.id} held 0→${q} (cond: held = 0 AND unallocated >= ${q}); Put Offer#${offer.id} PENDING expiresAt=+${this.s.config.detourOfferSeconds}s`);
      return clone(offer);
    });
  }

  /* ------------------------------------------------------------------ */
  /* Volunteer commands                                                   */
  /* ------------------------------------------------------------------ */

  respond(actor: Actor, offerId: string, answer: 'accept' | 'decline', meta: CommandMeta): Offer {
    return this.command(actor, `offer.${answer}`, meta, () => {
      this.requireRole(actor, 'volunteer');
      const o = this.offer(offerId);
      if (o.volunteerId !== actor.volunteerId) throw forbidden();
      if (meta.expectedVersion !== undefined && meta.expectedVersion !== o.version) throw conflict('Offer changed. Refresh to see its current state.', o);
      const now = this.now();
      // Expiry is decided here by server time, even if the reconciler has not run yet.
      if (o.status === 'PENDING' && now >= o.expiresAt) {
        this.expire(o);
      }
      if (o.status !== 'PENDING') {
        this.log(actor, `offer.${answer}`, `${this.vol(o.volunteerId).name} tapped ${answer} on ${o.kind} offer, but it was already ${o.status.toLowerCase()}`, 'conflict', o.id, `ConditionalCheckFailed: Offer#${o.id} status = PENDING AND :now < expiresAt`);
        throw new ApiError({ status: 409, code: o.status === 'EXPIRED' ? 'OFFER_EXPIRED' : 'OFFER_CLOSED', message: o.status === 'EXPIRED' ? 'Too late: this offer expired on the server.' : `This offer is already ${o.status.toLowerCase()}.`, current: clone(o) });
      }
      if (o.kind === 'job') answer === 'accept' ? this.acceptJob(actor, o) : this.closeJob(o, 'DECLINED', actor);
      else answer === 'accept' ? this.acceptDetour(actor, o) : this.closeDetour(o, 'DECLINED', actor);
      return clone(o);
    });
  }

  setShift(actor: Actor, onShift: boolean, meta: CommandMeta): Volunteer {
    return this.command(actor, 'setShift', meta, () => {
      this.requireRole(actor, 'volunteer');
      const v = this.vol(actor.volunteerId!);
      if (!onShift && (v.activeTripId || v.pendingOfferId)) throw new ApiError({ status: 409, code: 'BUSY', message: 'Finish or decline your current job before going off shift.' });
      v.onShift = onShift;
      this.log(actor, 'setShift', `${v.name} went ${onShift ? 'on' : 'off'} shift`, 'ok', v.id, `UpdateItem Volunteer#${v.id} onShift`);
      this.match();
      return { ...v, state: this.volunteerState(v) };
    });
  }

  /** Simulation only: move the vehicle half a leg at a time. */
  advance(actor: Actor, tripId: string, meta: CommandMeta): Trip {
    return this.command(actor, 'advance', meta, () => {
      this.requireRole(actor, 'volunteer');
      const t = this.trip(tripId);
      if (t.volunteerId !== actor.volunteerId) throw forbidden();
      if (t.status === 'COMPLETED' || t.status === 'CANCELLED') throw new ApiError({ status: 409, code: 'TRIP_CLOSED', message: 'Trip is finished.' });
      const stop = t.stops[t.nextStop];
      const dest = this.place(stop.placeId);
      if (t.progress >= 1) throw new ApiError({ status: 409, code: 'ARRIVED', message: `Already at ${dest.name}. Complete this stop first.` });
      t.progress = t.progress < 0.5 ? 0.5 : 1;
      t.position = lerp(t.legFrom, dest, t.progress);
      this.vol(t.volunteerId).position = { ...t.position };
      this.log(actor, 'advance', `${this.vol(t.volunteerId).name} ${t.progress === 1 ? `arrived at ${dest.name}` : `is halfway to ${dest.name}`} (simulated)`, 'ok', t.id);
      return clone(t);
    });
  }

  /** Volunteer confirms drop-off with the quantity the shelter actually accepted. */
  confirmDropoff(actor: Actor, input: { tripId: string; stopId: string; accepted: number; routeRevision: number }, meta: CommandMeta): Trip {
    return this.command(actor, 'confirmDropoff', meta, () => {
      this.requireRole(actor, 'volunteer');
      const t = this.trip(input.tripId);
      if (t.volunteerId !== actor.volunteerId) throw forbidden();
      if (input.routeRevision !== t.routeRevision) {
        this.log(actor, 'confirmDropoff', `Drop-off rejected: screen showed route r${input.routeRevision}, latest is r${t.routeRevision}`, 'conflict', t.id, `ConditionalCheckFailed: Trip#${t.id} routeRevision = ${input.routeRevision}`);
        throw new ApiError({ status: 409, code: 'STALE_ROUTE', message: 'Your route changed. Refresh to see the latest stops before confirming.', current: clone(t) });
      }
      const stop = t.stops[t.nextStop];
      if (!stop || stop.id !== input.stopId || stop.kind !== 'drop') throw new ApiError({ status: 409, code: 'WRONG_STOP', message: 'That is not your next stop on the latest route.', current: clone(t) });
      if (t.status !== 'LOADED') throw new ApiError({ status: 409, code: 'NOT_LOADED', message: 'Nothing has been checked out to you yet.' });
      if (t.progress < 1) throw new ApiError({ status: 409, code: 'NOT_ARRIVED', message: `You have not arrived at ${this.place(stop.placeId).name} yet.` });
      const a = input.accepted;
      if (!Number.isInteger(a) || a < 0 || a > stop.allocated || a > t.custody) throw new ApiError({ status: 422, code: 'INVALID_COUNT', message: `Accepted count must be between 0 and ${Math.min(stop.allocated, t.custody)}.` });
      const r = this.req(stop.requestId!);
      t.custody -= a;
      t.delivered += a;
      r.committed -= stop.allocated;
      r.delivered += a;
      stop.actual = a;
      stop.status = 'done';
      const short = stop.allocated - a;
      if (short > 0) {
        const lot = this.ensureLot(t, 'Shelter accepted fewer than allocated');
        lot.unallocated += short;
      }
      r.status = r.delivered >= r.quantity ? 'DELIVERED' : r.committed > 0 ? this.activeStatus(r) : 'PARTIAL';
      this.bump(r, this.now());
      t.version++;
      this.log(actor, 'confirmDropoff', `${this.vol(t.volunteerId).name} delivered ${a} to ${this.place(stop.placeId).name}${short ? ` (${short} refused, stays on vehicle)` : ''}`, 'ok', t.id, `TransactWriteItems: Trip#${t.id} custody −${a} (cond: routeRevision = ${t.routeRevision} AND custody >= ${a}); Request#${r.id} committed −${stop.allocated}, delivered +${a}`);
      this.leaveStop(t);
      return clone(t);
    });
  }

  /* ------------------------------------------------------------------ */
  /* Hub commands                                                         */
  /* ------------------------------------------------------------------ */

  /** Hub checks stock out to the volunteer: reservation → physical custody. */
  checkout(actor: Actor, input: { tripId: string; quantity: number; expectedRouteRevision: number; bulkContactConfirmed?: boolean }, meta: CommandMeta): Trip {
    return this.command(actor, 'checkout', meta, () => {
      this.requireRole(actor, 'hub');
      const t = this.trip(input.tripId);
      const now = this.now();
      if (t.status !== 'RESERVED') throw new ApiError({ status: 409, code: 'NOT_RESERVED', message: 'This trip has already been loaded or closed.', current: clone(t) });
      if (input.expectedRouteRevision !== t.routeRevision) throw new ApiError({ status: 409, code: 'STALE_ROUTE', message: 'The shelter changed this trip. Refresh before loading.', current: clone(t) });
      if (t.nextStop !== 0 || t.progress < 1) throw new ApiError({ status: 409, code: 'NOT_AT_HUB', message: `${this.vol(t.volunteerId).name} has not arrived at the hub yet.` });
      const q = input.quantity;
      if (!Number.isInteger(q) || q < t.core || q > t.reserved) throw new ApiError({ status: 422, code: 'INVALID_COUNT', message: `Count between ${t.core} and ${t.reserved} blankets.` });
      for (const st of t.stops.filter((x) => x.kind === 'drop' && x.status === 'pending')) {
        const r = this.req(st.requestId!);
        if (r.status === 'NEEDS_RECONFIRM' || !r.confirmationExpiresAt || r.confirmationExpiresAt <= now) {
          r.status = 'NEEDS_RECONFIRM';
          this.log(actor, 'checkout', `Loading blocked: ${this.shelterName(r.shelterId)} confirmation is stale`, 'rejected', r.id, `ConditionalCheckFailed: Request#${r.id} confirmationExpiresAt > :now`);
          throw new ApiError({ status: 409, code: 'RECONFIRM_REQUIRED', message: `${this.shelterName(r.shelterId)} must reconfirm quantity and receiving window before loading.`, current: this.withDerived(r) });
        }
        if (r.bulk && !r.bulkContactConfirmed) {
          if (!input.bulkContactConfirmed) throw new ApiError({ status: 409, code: 'BULK_CONTACT_REQUIRED', message: `Bulk load (${r.quantity}): confirm with ${this.shelterName(r.shelterId)}'s receiving contact before loading.` });
          r.bulkContactConfirmed = true;
        }
      }
      const inv = this.s.inventory;
      inv.reserved -= t.reserved;
      inv.free += t.reserved - q;
      t.buffer = q - t.core;
      t.custody = q;
      t.reserved = 0;
      t.status = 'LOADED';
      t.loadedAt = now;
      t.stops[0].actual = q;
      t.stops[0].status = 'done';
      const ret = t.stops.find((x) => x.kind === 'return')!;
      ret.allocated = t.buffer;
      for (const st of t.stops.filter((x) => x.kind === 'drop')) {
        const r = this.req(st.requestId!);
        r.status = 'IN_TRANSIT';
      }
      if (t.buffer > 0) {
        const lot = this.ensureLot(t, `Buffer of ${t.buffer} extra`);
        lot.unallocated += t.buffer;
        lot.publishUntil = now + this.s.config.surplusPublishMinutes * MIN;
      }
      t.version++;
      this.log(actor, 'checkout', `Hub checked out ${q} to ${this.vol(t.volunteerId).name} (${t.core} core + ${t.buffer} buffer)`, 'ok', t.id, `TransactWriteItems: Hub#blanket reserved −${q} (cond: reserved >= ${q}); Trip#${t.id} RESERVED→LOADED custody=${q}`);
      this.leaveStop(t);
      return clone(t);
    });
  }

  /** Hub physically counts stock back in from a vehicle. */
  checkin(actor: Actor, input: { tripId: string; quantity: number }, meta: CommandMeta): Trip {
    return this.command(actor, 'checkin', meta, () => {
      this.requireRole(actor, 'hub');
      const t = this.trip(input.tripId);
      const stop = t.stops[t.nextStop];
      if (!stop || stop.kind !== 'return') throw new ApiError({ status: 409, code: 'NOT_RETURNING', message: 'This vehicle still has deliveries before it returns.' });
      if (t.progress < 1) throw new ApiError({ status: 409, code: 'NOT_AT_HUB', message: `${this.vol(t.volunteerId).name} has not reached the hub yet.` });
      if (input.quantity !== t.custody) throw new ApiError({ status: 422, code: 'COUNT_MISMATCH', message: `Vehicle should hold ${t.custody}. Recount, or record an adjustment if stock is missing.` });
      const q = t.custody;
      t.custody = 0;
      t.returned += q;
      stop.actual = q;
      stop.status = 'done';
      this.s.inventory.free += q;
      this.s.inventory.returnedToday += q;
      if (t.surplusLotId) this.lot(t.surplusLotId).status = 'CLOSED';
      this.log(actor, 'checkin', `Hub checked ${q} back in from ${this.vol(t.volunteerId).name}`, 'ok', t.id, `TransactWriteItems: Trip#${t.id} custody −${q} (cond: custody = ${q}); Hub#blanket free +${q}`);
      this.complete(t);
      this.match();
      return clone(t);
    });
  }

  confirmBulkContact(actor: Actor, requestId: string, meta: CommandMeta): BlanketRequest {
    return this.command(actor, 'confirmBulkContact', meta, () => {
      this.requireRole(actor, 'hub');
      const r = this.req(requestId);
      r.bulkContactConfirmed = true;
      if (r.bulkReview) r.bulkReview = undefined;
      this.bump(r, this.now());
      this.log(actor, 'confirmBulkContact', `Hub confirmed by phone that ${this.shelterName(r.shelterId)} will receive ${r.quantity}`, 'ok', r.id, `UpdateItem Request#${r.id} bulkContactConfirmed`);
      return this.withDerived(r);
    });
  }

  /* ------------------------------------------------------------------ */
  /* Reconciliation                                                       */
  /* ------------------------------------------------------------------ */

  /** Scheduled reconciler + lazy expiry on every read/write. Idempotent. */
  tick() {
    const now = this.now();
    for (const o of this.s.offers) if (o.status === 'PENDING' && now >= o.expiresAt) this.expire(o);
    for (const r of this.s.requests) {
      if (r.status !== 'NEEDS_RECONFIRM' && r.confirmationExpiresAt && r.confirmationExpiresAt <= now && r.committed > 0 && r.delivered < r.quantity) {
        const t = this.s.trips.find((x) => x.status === 'RESERVED' && x.stops.some((st) => st.requestId === r.id));
        if (t) r.status = 'NEEDS_RECONFIRM';
      }
    }
    this.match();
  }

  /** Race helper for the demo: accept and expiry land at exactly expiresAt. */
  raceAtDeadline(offerId: string, actor: Actor): { winner: 'expired'; acceptError: string } | { winner: 'accepted' } {
    const o = this.offer(offerId);
    const delta = o.expiresAt - this.now();
    this.clockOffset += delta; // server clock now == expiresAt exactly
    try {
      this.respond(actor, offerId, 'accept', { idempotencyKey: `race-${offerId}` });
      return { winner: 'accepted' };
    } catch (e) {
      return { winner: 'expired', acceptError: (e as Error).message };
    }
  }

  /* ------------------------------------------------------------------ */
  /* Internals: matching                                                  */
  /* ------------------------------------------------------------------ */

  rank(r: BlanketRequest): CandidateReason[] {
    const now = this.now();
    const need = r.quantity - r.committed - r.delivered;
    const shelterPlace = this.place(this.shelter(r.shelterId).placeId);
    const declined = new Set(this.s.declined[r.id] ?? []);
    const out: CandidateReason[] = this.s.volunteers.map((v) => {
      const toHub = travelMinutes(v.position, HUB);
      const toShelter = travelMinutes(HUB, shelterPlace);
      const total = toHub + toShelter;
      const base = { volunteerId: v.id, name: v.name, toHub, toShelter, total, tripsToday: v.tripsToday };
      const st = this.volunteerState(v);
      if (st === 'off_shift') return { ...base, eligible: false, reason: 'Off shift' };
      if (st === 'on_trip') return { ...base, eligible: false, reason: 'On another trip' };
      if (st === 'offered') return { ...base, eligible: false, reason: 'Already holding an offer' };
      if (st === 'cooldown') return { ...base, eligible: false, reason: `Resting after 2 trips until ${clock(v.cooldownUntil!)}` };
      if (declined.has(v.id)) return { ...base, eligible: false, reason: 'Declined or let this offer expire' };
      if (v.capacity < need) return { ...base, eligible: false, reason: `Carries ${v.capacity}, needs ${need}` };
      if (now + (total + this.s.config.stopHandlingMinutes) * MIN > r.window.end) return { ...base, eligible: false, reason: `Arrives after the window closes (${total} min)` };
      return { ...base, eligible: true, reason: '' };
    });
    const eligible = out.filter((c) => c.eligible).sort((a, b) => a.total! - b.total!);
    if (eligible.length) {
      const fastest = eligible[0].total!;
      const near = eligible.filter((c) => c.total! - fastest <= 5);
      const far = eligible.filter((c) => c.total! - fastest > 5);
      near.sort((a, b) => a.tripsToday - b.tripsToday || a.total! - b.total! || a.volunteerId.localeCompare(b.volunteerId));
      far.sort((a, b) => a.total! - b.total! || a.volunteerId.localeCompare(b.volunteerId));
      [...near, ...far].forEach((c, i) => {
        c.rank = i + 1;
        if (i === 0) c.reason = near.length > 1 && c.total !== fastest ? `Within 5 min of fastest, fewer trips today (${c.tripsToday})` : `Fastest: ${c.toHub} to hub + ${c.toShelter} to shelter`;
        else if (near.includes(c)) c.reason = c.tripsToday > near[0].tripsToday ? `Within 5 min, but ${c.tripsToday} trip${c.tripsToday === 1 ? '' : 's'} today` : `Within 5 min, ${c.total} min total`;
        else c.reason = `${c.total! - fastest} min slower than fastest`;
      });
      return [...near, ...far, ...out.filter((c) => !c.eligible)];
    }
    return out;
  }

  private match() {
    const queue = this.s.requests
      .filter((r) => r.status === 'QUEUED' && r.quantity - r.committed - r.delivered > 0 && !this.s.offers.some((o) => o.kind === 'job' && o.requestId === r.id && o.status === 'PENDING'))
      .sort((a, b) => a.createdAt - b.createdAt);
    for (const r of queue) this.offerNext(r);
  }

  private offerNext(r: BlanketRequest) {
    const need = r.quantity - r.committed - r.delivered;
    const inv = this.s.inventory;
    if (inv.free < need) return; // waiting for stock; stays QUEUED
    const ranking = this.rank(r);
    const pick = ranking.find((c) => c.eligible);
    if (!pick) return; // stays QUEUED
    const v = this.vol(pick.volunteerId);
    const otherKnown = this.s.requests.filter((x) => x.id !== r.id && x.status === 'QUEUED').reduce((n, x) => n + Math.max(0, x.quantity - x.committed - x.delivered), 0);
    const buffer = Math.max(0, Math.min(10, Math.floor(0.05 * need), inv.free - need - otherKnown, v.capacity - need));
    const now = this.now();
    const offer: JobOffer = {
      id: this.id('job'),
      kind: 'job',
      version: 1,
      status: 'PENDING',
      volunteerId: v.id,
      requestId: r.id,
      shelterId: r.shelterId,
      hubId: HUB.id,
      quantity: need,
      buffer,
      issuedAt: now,
      expiresAt: now + this.s.config.jobOfferSeconds * 1000,
      ranking,
    };
    inv.free -= need + buffer;
    inv.held += need + buffer;
    v.pendingOfferId = offer.id;
    r.status = 'MATCHING';
    this.s.offers.push(offer);
    this.log(SYSTEM, 'dispatch', `Offered ${need}${buffer ? ` + ${buffer} buffer` : ''} for ${this.shelterName(r.shelterId)} to ${v.name}: ${pick.reason}`, 'system', offer.id, `TransactWriteItems: Hub#blanket free −${need + buffer}, held +${need + buffer} (cond: free >= ${need + buffer}); Volunteer#${v.id} pendingOffer (cond: attribute_not_exists); Put Offer#${offer.id}`);
  }

  private acceptJob(actor: Actor, o: JobOffer) {
    const now = this.now();
    const r = this.req(o.requestId);
    const v = this.vol(o.volunteerId);
    const inv = this.s.inventory;
    const units = o.quantity + o.buffer;
    inv.held -= units;
    inv.reserved += units;
    const shelterPlace = this.place(this.shelter(r.shelterId).placeId);
    const trip: Trip = {
      id: this.id('trip'),
      volunteerId: v.id,
      hubId: HUB.id,
      status: 'RESERVED',
      version: 1,
      routeRevision: 1,
      stops: [
        { id: this.id('st'), kind: 'pickup', placeId: HUB.id, allocated: units, status: 'pending' },
        { id: this.id('st'), kind: 'drop', placeId: shelterPlace.id, shelterId: r.shelterId, requestId: r.id, allocated: o.quantity, status: 'pending' },
        { id: this.id('st'), kind: 'return', placeId: HUB.id, allocated: o.buffer, status: 'pending' },
      ],
      nextStop: 0,
      position: { ...v.position },
      legFrom: { ...v.position },
      progress: 0,
      core: o.quantity,
      buffer: o.buffer,
      reserved: units,
      custody: 0,
      delivered: 0,
      returned: 0,
      createdAt: now,
    };
    this.s.trips.push(trip);
    o.status = 'ACCEPTED';
    o.version++;
    o.resolvedAt = now;
    o.resolution = 'Accepted';
    v.pendingOfferId = undefined;
    v.activeTripId = trip.id;
    r.committed += o.quantity;
    r.status = 'ASSIGNED';
    this.bump(r, now);
    this.log(actor, 'offer.accept', `${v.name} accepted ${o.quantity}${o.buffer ? ` + ${o.buffer} buffer` : ''} for ${this.shelterName(r.shelterId)}`, 'ok', o.id, `TransactWriteItems: Offer#${o.id} PENDING→ACCEPTED (cond: status = PENDING AND :now < expiresAt AND version = ${o.version - 1}); Hub#blanket held→reserved ${units}; Put Trip#${trip.id}`);
  }

  private closeJob(o: JobOffer, status: 'DECLINED' | 'EXPIRED', actor: Actor) {
    const r = this.req(o.requestId);
    const v = this.vol(o.volunteerId);
    const units = o.quantity + o.buffer;
    this.s.inventory.held -= units;
    this.s.inventory.free += units;
    o.status = status;
    o.version++;
    o.resolvedAt = this.now();
    o.resolution = status === 'DECLINED' ? 'Declined by volunteer' : 'No response before expiry';
    v.pendingOfferId = undefined;
    (this.s.declined[r.id] ??= []).push(v.id);
    if (r.status === 'MATCHING') r.status = 'QUEUED';
    this.log(actor, status === 'DECLINED' ? 'offer.decline' : 'offer.expire', `${v.name} ${status === 'DECLINED' ? 'declined' : 'let expire'} the job for ${this.shelterName(r.shelterId)} · hold of ${units} released, trying next volunteer`, status === 'DECLINED' ? 'ok' : 'system', o.id, `TransactWriteItems: Offer#${o.id} PENDING→${status} (cond: status = PENDING${status === 'EXPIRED' ? ' AND :now >= expiresAt' : ''}); Hub#blanket held −${units}, free +${units}`);
    this.match();
  }

  /* ------------------------------------------------------------------ */
  /* Internals: demand changes and surplus                                */
  /* ------------------------------------------------------------------ */

  private changeQuantity(actor: Actor, r: BlanketRequest, newQty: number) {
    const before = r.quantity;
    const now = this.now();
    const cfg = this.s.config;
    r.quantity = newQty;
    r.bulk = newQty >= cfg.bulkThreshold;
    const shelter = this.shelterName(r.shelterId);
    const pending = this.s.offers.find((o): o is JobOffer => o.kind === 'job' && o.requestId === r.id && o.status === 'PENDING');
    const trip = this.s.trips.find((t) => t.status !== 'COMPLETED' && t.status !== 'CANCELLED' && t.stops.some((st) => st.requestId === r.id && st.kind === 'drop' && st.status === 'pending'));
    const stop = trip?.stops.find((st) => st.requestId === r.id && st.kind === 'drop' && st.status === 'pending');

    if (pending) {
      // Withdraw the offer; matching reruns with the new quantity.
      const units = pending.quantity + pending.buffer;
      this.s.inventory.held -= units;
      this.s.inventory.free += units;
      pending.status = 'WITHDRAWN';
      pending.version++;
      pending.resolvedAt = now;
      pending.resolution = 'Shelter changed quantity';
      this.vol(pending.volunteerId).pendingOfferId = undefined;
      r.status = newQty > r.delivered ? 'QUEUED' : 'CANCELLED';
      this.log(actor, 'changeQuantity', `${shelter} changed ${before} → ${newQty} while an offer was out · offer withdrawn, rematching`, 'ok', r.id, `TransactWriteItems: Request#${r.id} v${r.version}; Offer#${pending.id} PENDING→WITHDRAWN; Hub#blanket held→free ${units}`);
      return;
    }

    if (!trip || !stop) {
      r.status = newQty === 0 ? 'CANCELLED' : r.delivered >= newQty ? 'DELIVERED' : 'QUEUED';
      this.log(actor, 'changeQuantity', `${shelter} changed need ${before} → ${newQty}`, 'ok', r.id, `UpdateItem Request#${r.id} quantity (cond: version = :expected)`);
      return;
    }

    const newAlloc = Math.max(0, newQty - r.delivered);
    const delta = newAlloc - stop.allocated;
    const inv = this.s.inventory;

    if (trip.status === 'RESERVED') {
      if (delta <= 0) {
        // Release the difference back to free hub stock.
        const newBuffer = Math.min(trip.buffer, Math.floor(0.05 * newAlloc));
        const release = -delta + (trip.buffer - newBuffer);
        trip.reserved -= release;
        trip.core = newAlloc;
        trip.buffer = newBuffer;
        inv.reserved -= release;
        inv.free += release;
        stop.allocated = newAlloc;
        r.committed = newAlloc;
        trip.stops.find((x) => x.kind === 'return')!.allocated = newBuffer;
        if (newAlloc === 0) {
          stop.status = 'skipped';
          r.status = 'CANCELLED';
        }
      } else if (delta <= trip.buffer) {
        // Absorb from the reserved buffer: no extra stock, no reroute.
        trip.buffer -= delta;
        trip.core += delta;
        stop.allocated = newAlloc;
        r.committed = newAlloc;
        trip.stops.find((x) => x.kind === 'return')!.allocated = trip.buffer;
        this.log(actor, 'changeQuantity', `${shelter} changed ${before} → ${newQty}: covered by the ${delta}-blanket buffer already reserved, no reroute`, 'ok', r.id, `TransactWriteItems: Request#${r.id} v${r.version}; Trip#${trip.id} core +${delta}, buffer −${delta} (cond: buffer >= ${delta})`);
        trip.version++;
        return;
      } else {
        const v = this.vol(trip.volunteerId);
        const fromBuffer = trip.buffer;
        const extraRoom = Math.min(delta - fromBuffer, inv.free, v.capacity - trip.reserved);
        trip.buffer = 0;
        trip.core += fromBuffer + extraRoom;
        trip.reserved += extraRoom;
        inv.free -= extraRoom;
        inv.reserved += extraRoom;
        stop.allocated += fromBuffer + extraRoom;
        r.committed = stop.allocated;
        const rest = delta - fromBuffer - extraRoom;
        r.quantity = r.delivered + stop.allocated;
        trip.stops.find((x) => x.kind === 'return')!.allocated = 0;
        if (rest > 0) this.queueBalance(actor, r, rest);
      }
      trip.routeRevision++;
      trip.version++;
      this.log(actor, 'changeQuantity', `${shelter} changed ${before} → ${newQty} before loading · reservation adjusted`, 'ok', r.id, `TransactWriteItems: Request#${r.id}; Trip#${trip.id} routeRevision ${trip.routeRevision - 1}→${trip.routeRevision}; Hub#blanket reserved/free`);
      if (stop.allocated === 0 && !trip.stops.some((x) => x.kind === 'drop' && x.status === 'pending')) this.cancelReservedTrip(trip);
      return;
    }

    // Loaded: units are physically on the vehicle.
    if (delta < 0) {
      const freed = -delta;
      stop.allocated = newAlloc;
      r.committed = newAlloc;
      if (newAlloc === 0) stop.status = 'skipped';
      const bulkCut = freed >= cfg.bulkThreshold;
      const lot = this.ensureLot(trip, newAlloc === 0 ? `${shelter} cancelled` : `${shelter} cut ${before} → ${newQty}`);
      lot.unallocated += freed;
      lot.publishUntil = now + cfg.surplusPublishMinutes * MIN;
      if (lot.status === 'CLOSED' && lot.held === 0) lot.status = 'OPEN';
      if (bulkCut) {
        lot.bulkReview = true;
        r.bulkReview = { from: before, to: newQty, at: now };
        r.bulkContactConfirmed = false;
      }
      trip.routeRevision++;
      trip.version++;
      this.syncReturn(trip);
      this.log(actor, 'changeQuantity', bulkCut
        ? `${shelter} cut ${before} → ${newQty} after pickup · bulk review: ${freed} will return to hub, not broadcast`
        : `${shelter} cut ${before} → ${newQty} after pickup · ${newAlloc ? `keeps ${newAlloc}, ` : 'stop skipped, '}${freed} now spare on ${this.vol(trip.volunteerId).name}'s vehicle`, 'ok', r.id, `TransactWriteItems: Request#${r.id} v${r.version}; Trip#${trip.id} routeRevision→${trip.routeRevision}; Lot#${lot.id} unallocated +${freed}`);
      if (newAlloc === 0 && r.delivered === 0) r.status = 'CANCELLED';
      if (trip.stops[trip.nextStop].status !== 'pending') this.leaveStop(trip);
      return;
    }
    if (delta > 0) {
      const lot = trip.surplusLotId ? this.lot(trip.surplusLotId) : undefined;
      const onboard = lot ? lot.unallocated : 0;
      const take = Math.min(delta, onboard);
      if (lot && take > 0) lot.unallocated -= take;
      stop.allocated += take;
      r.committed = stop.allocated;
      r.quantity = r.delivered + stop.allocated;
      const rest = delta - take;
      trip.routeRevision++;
      trip.version++;
      this.syncReturn(trip);
      this.log(actor, 'changeQuantity', `${shelter} raised ${before} → ${newQty} after pickup · ${take} from onboard spare${rest ? `, ${rest} queued as a separate request` : ''}`, 'ok', r.id, `TransactWriteItems: Request#${r.id}; Trip#${trip.id} allocation +${take} (cond: lot.unallocated >= ${take})`);
      if (rest > 0) this.queueBalance(actor, r, rest);
    }
  }

  private queueBalance(actor: Actor, r: BlanketRequest, rest: number) {
    const now = this.now();
    const extra: BlanketRequest = {
      ...clone(r),
      id: this.id('req'),
      version: 1,
      status: 'QUEUED',
      source: 'regular',
      netNeed: rest,
      quantity: rest,
      committed: 0,
      delivered: 0,
      bulk: rest >= this.s.config.bulkThreshold,
      bulkContactConfirmed: false,
      bulkReview: undefined,
      createdAt: now,
      updatedAt: now,
    };
    this.s.requests.push(extra);
    this.log(actor, 'queueBalance', `Queued the remaining ${rest} for ${this.shelterName(r.shelterId)} as its own request`, 'ok', extra.id, `PutItem Request#${extra.id} (attribute_not_exists)`);
  }

  private cancelReservedTrip(t: Trip) {
    const inv = this.s.inventory;
    inv.reserved -= t.reserved;
    inv.free += t.reserved;
    t.reserved = 0;
    t.status = 'CANCELLED';
    const v = this.vol(t.volunteerId);
    v.activeTripId = undefined;
    this.log(SYSTEM, 'tripCancelled', `Trip for ${v.name} cancelled before loading · reservation released`, 'system', t.id, `TransactWriteItems: Trip#${t.id} RESERVED→CANCELLED; Hub#blanket reserved→free`);
  }

  private ensureLot(t: Trip, reason: string): SurplusLot {
    if (t.surplusLotId) {
      const l = this.lot(t.surplusLotId);
      l.reason = reason;
      return l;
    }
    const now = this.now();
    const lot: SurplusLot = { id: this.id('lot'), tripId: t.id, unallocated: 0, held: 0, assigned: 0, status: 'OPEN', bulkReview: false, createdAt: now, publishUntil: now + this.s.config.surplusPublishMinutes * MIN, reason };
    this.s.lots.push(lot);
    t.surplusLotId = lot.id;
    return lot;
  }

  /** Return stop always expects whatever is on board and not promised to a pending drop. */
  private syncReturn(t: Trip) {
    const ret = t.stops.find((x) => x.kind === 'return');
    if (!ret) return;
    const promised = t.stops.filter((x) => x.kind === 'drop' && x.status === 'pending').reduce((n, x) => n + x.allocated, 0);
    ret.allocated = Math.max(0, (t.status === 'RESERVED' ? t.reserved : t.custody) - promised);
  }

  /** Remaining route cost from the vehicle's current position, with and without shelter B. */
  detourQuote(t: Trip, shelterId: string) {
    const cfg = this.s.config;
    const pos = t.position;
    const pendingDrops = t.stops.filter((x) => x.kind === 'drop' && x.status === 'pending').map((x) => this.place(x.placeId));
    const b = this.place(this.shelter(shelterId).placeId);
    const path = (pts: Point[]) => pts.slice(1).reduce((n, p, i) => n + travelMinutes(pts[i], p), 0);
    const baseline = path([pos, ...pendingDrops, HUB]);
    const via = path([pos, ...pendingDrops, b, HUB]) + cfg.stopHandlingMinutes;
    const detour = Math.max(0, via - baseline);
    const now = this.now();
    const sh = this.shelter(shelterId);
    // Seeded shelters receive at any time unless an open request of theirs says otherwise.
    const windowOpen = this.s.requests.every((r) => r.shelterId !== sh.id || r.status === 'CANCELLED' || r.status === 'DELIVERED' || r.window.end > now);
    return { baseline, via, detour, viable: detour <= cfg.detourMaxMinutes && windowOpen };
  }

  private acceptDetour(actor: Actor, o: DetourOffer) {
    const t = this.trip(o.tripId);
    const lot = this.lot(o.lotId);
    if (t.routeRevision !== o.routeRevisionAtIssue) {
      this.closeDetour(o, 'WITHDRAWN', actor, 'Route changed since the offer');
      throw new ApiError({ status: 409, code: 'STALE_ROUTE', message: 'Your route changed after this offer was made, so it was withdrawn.', current: clone(o) });
    }
    if (lot.held !== o.quantity) throw conflict('Held quantity no longer matches this offer.', o);
    const q = this.detourQuote(t, o.shelterId);
    if (!q.viable) {
      this.closeDetour(o, 'WITHDRAWN', actor, 'No longer viable from current position');
      throw new ApiError({ status: 409, code: 'NOT_VIABLE', message: 'From where you are now this detour no longer makes sense. Stock returns to the hub.', current: clone(o) });
    }
    const now = this.now();
    const shelter = this.shelter(o.shelterId);
    const req: BlanketRequest = {
      id: this.id('req'),
      shelterId: o.shelterId,
      version: 1,
      status: 'IN_TRANSIT',
      source: 'surplus',
      target: o.quantity,
      onHand: 0,
      externalInbound: 0,
      systemInbound: 0,
      netNeed: 0,
      quantity: o.quantity,
      committed: o.quantity,
      delivered: 0,
      window: { start: now, end: now + 4 * 60 * MIN },
      confirmedAt: o.issuedAt,
      confirmationExpiresAt: now + this.s.config.confirmationTtlMinutes * MIN,
      bulk: false,
      bulkContactConfirmed: false,
      originOfferId: o.id,
      createdAt: now,
      updatedAt: now,
    };
    this.s.requests.push(req);
    const drop: TripStop = { id: this.id('st'), kind: 'drop', placeId: shelter.placeId, shelterId: shelter.id, requestId: req.id, allocated: o.quantity, status: 'pending', addedByDetour: true };
    const retIdx = t.stops.findIndex((x) => x.kind === 'return');
    t.stops.splice(retIdx, 0, drop);
    lot.held = 0;
    lot.assigned += o.quantity;
    lot.status = 'CLOSED';
    o.status = 'ACCEPTED';
    o.version++;
    o.resolvedAt = now;
    o.resolution = `Added ${shelter.name} (+${q.detour} min)`;
    t.routeRevision++;
    t.version++;
    if (t.status === 'RETURNING') t.status = 'LOADED';
    // Re-aim the current leg if the vehicle was heading to the hub.
    if (t.stops[t.nextStop].id === drop.id) {
      t.legFrom = { ...t.position };
      t.progress = 0;
    }
    this.syncReturn(t);
    this.log(actor, 'offer.accept', `${this.vol(o.volunteerId).name} accepted the detour: ${o.quantity} to ${shelter.name}, +${q.detour} min`, 'ok', o.id, `TransactWriteItems: Offer#${o.id} PENDING→ACCEPTED (cond: status = PENDING AND :now < expiresAt AND routeRevision = ${o.routeRevisionAtIssue}); Lot#${lot.id} held ${o.quantity}→0, assigned +${o.quantity}; Trip#${t.id} routeRevision→${t.routeRevision}; Put Request#${req.id}`);
  }

  private closeDetour(o: DetourOffer, status: 'DECLINED' | 'EXPIRED' | 'WITHDRAWN', actor: Actor, why?: string) {
    const lot = this.lot(o.lotId);
    const t = this.trip(o.tripId);
    // Release the hold to on-vehicle surplus only. Nothing goes back to the hub until checked in.
    lot.unallocated += lot.held;
    lot.held = 0;
    lot.status = 'CLOSED';
    o.status = status;
    o.version++;
    o.resolvedAt = this.now();
    o.resolution = why ?? (status === 'DECLINED' ? 'Declined by volunteer' : 'No response in 3 minutes');
    this.syncReturn(t);
    let fallback = '';
    if (o.fallbackOptIn) {
      const id = `req-fb-${o.id}`; // deterministic: replays converge on one request
      if (!this.s.requests.some((r) => r.id === id)) {
        const now = this.now();
        const r: BlanketRequest = {
          id,
          shelterId: o.shelterId,
          version: 1,
          status: 'QUEUED',
          source: 'fallback',
          target: o.quantity,
          onHand: 0,
          externalInbound: 0,
          systemInbound: 0,
          netNeed: o.quantity,
          quantity: o.quantity,
          committed: 0,
          delivered: 0,
          window: { start: now, end: now + 6 * 60 * MIN },
          confirmedAt: o.issuedAt,
          confirmationExpiresAt: now + this.s.config.confirmationTtlMinutes * MIN,
          bulk: false,
          bulkContactConfirmed: false,
          originOfferId: o.id,
          createdAt: now,
          updatedAt: now,
        };
        this.s.requests.push(r);
        o.fallbackRequestId = id;
        fallback = ` · ${o.quantity} queued as a regular request for ${this.shelterName(o.shelterId)}`;
      }
    }
    this.log(actor, `offer.${status.toLowerCase()}`, `Detour to ${this.shelterName(o.shelterId)} ${status.toLowerCase()}: ${o.quantity} stay on the vehicle and return to hub${fallback}`, status === 'DECLINED' ? 'ok' : 'system', o.id, `TransactWriteItems: Offer#${o.id} PENDING→${status} (cond: status = PENDING${status === 'EXPIRED' ? ' AND :now >= expiresAt' : ''}); Lot#${lot.id} held→unallocated ${o.quantity}${o.fallbackOptIn ? `; Put Request#req-fb-${o.id} (attribute_not_exists)` : ''}`);
    this.match();
  }

  private expire(o: Offer) {
    if (o.kind === 'job') this.closeJob(o, 'EXPIRED', SYSTEM);
    else this.closeDetour(o, 'EXPIRED', SYSTEM);
  }

  /* ------------------------------------------------------------------ */
  /* Internals: trip progression                                          */
  /* ------------------------------------------------------------------ */

  private leaveStop(t: Trip) {
    // Advance past done/skipped stops.
    while (t.nextStop < t.stops.length && t.stops[t.nextStop].status !== 'pending') t.nextStop++;
    t.legFrom = { ...t.position };
    t.progress = 0;
    const pendingDrops = t.stops.some((x) => x.kind === 'drop' && x.status === 'pending');
    if (!pendingDrops && t.status === 'LOADED') t.status = 'RETURNING';
    this.syncReturn(t);
    const ret = t.stops.find((x) => x.kind === 'return');
    if (!pendingDrops && t.custody === 0 && ret && ret.status === 'pending' && t.status !== 'RESERVED') {
      // Nothing to return: drop the final hub leg.
      ret.status = 'skipped';
      ret.allocated = 0;
      if (t.surplusLotId) this.lot(t.surplusLotId).status = 'CLOSED';
      this.complete(t);
    }
  }

  private complete(t: Trip) {
    const now = this.now();
    t.status = 'COMPLETED';
    t.completedAt = now;
    t.version++;
    const v = this.vol(t.volunteerId);
    v.activeTripId = undefined;
    v.tripsToday += 1;
    v.pairCount += 1;
    let note = `trip ${v.pairCount} of the pair`;
    if (v.pairCount >= 2) {
      v.cooldownUntil = now + this.s.config.cooldownMinutes * MIN;
      v.pairCount = 0;
      note = `second trip done · resting until ${clock(v.cooldownUntil)}`;
    }
    this.log(SYSTEM, 'tripCompleted', `${v.name} completed a trip (${note})`, 'system', t.id, `TransactWriteItems: Trip#${t.id} →COMPLETED (cond: custody = 0); Volunteer#${v.id} tripsToday +1${v.cooldownUntil && v.cooldownUntil > now ? `, cooldownUntil` : ''}`);
  }

  /* ------------------------------------------------------------------ */
  /* Helpers                                                              */
  /* ------------------------------------------------------------------ */

  volunteerState(v: Volunteer): Volunteer['state'] {
    if (!v.onShift) return 'off_shift';
    if (v.activeTripId) return 'on_trip';
    if (v.pendingOfferId) return 'offered';
    if (v.cooldownUntil && v.cooldownUntil > this.now()) return 'cooldown';
    return 'available';
  }

  private recompute(r: BlanketRequest) {
    // Inbound from OTHER active Blankit deliveries to this shelter (this request's own units excluded).
    r.systemInbound = this.s.requests.filter((x) => x.id !== r.id && x.shelterId === r.shelterId && x.status !== 'CANCELLED').reduce((n, x) => n + x.committed, 0);
    r.netNeed = Math.max(0, r.target - r.onHand - r.externalInbound - r.systemInbound);
  }

  private withDerived(r: BlanketRequest): BlanketRequest {
    const c = clone(r);
    c.systemInbound = this.s.requests.filter((x) => x.id !== r.id && x.shelterId === r.shelterId && x.status !== 'CANCELLED').reduce((n, x) => n + x.committed, 0);
    return c;
  }

  private confirm(r: BlanketRequest, now: number) {
    r.confirmedAt = now;
    r.confirmationExpiresAt = now + this.s.config.confirmationTtlMinutes * MIN;
    if (r.status === 'DRAFT') r.status = r.quantity > 0 ? 'QUEUED' : 'DELIVERED';
  }

  private activeStatus(r: BlanketRequest): BlanketRequest['status'] {
    const t = this.s.trips.find((x) => x.stops.some((st) => st.requestId === r.id && st.status === 'pending'));
    if (!t) return 'QUEUED';
    return t.status === 'RESERVED' ? 'ASSIGNED' : 'IN_TRANSIT';
  }

  private bump(r: BlanketRequest, now: number) {
    r.version++;
    r.updatedAt = now;
  }

  private expectVersion(r: BlanketRequest, meta: CommandMeta) {
    if (meta.expectedVersion !== undefined && meta.expectedVersion !== r.version) {
      throw new ApiError({ status: 409, code: 'VERSION_CONFLICT', message: 'This request changed since you opened it. Review the latest numbers.', current: this.withDerived(r) });
    }
  }

  private requireRole(actor: Actor, role: Actor['role']) {
    if (actor.role !== role) throw forbidden();
  }

  private command<T>(actor: Actor, name: string, meta: CommandMeta, fn: () => T): T {
    const key = `${actor.id}:${name}:${meta.idempotencyKey}`;
    const prior = this.s.receipts.get(key);
    if (prior) {
      if (prior.ok) return clone(prior.value) as T;
      throw prior.error;
    }
    this.tick();
    try {
      const value = fn();
      this.s.receipts.set(key, { ok: true, value: clone(value) });
      return value;
    } catch (e) {
      if (e instanceof ApiError) {
        this.s.receipts.set(key, { ok: false, error: e });
        if (e.status === 409 && !this.s.audit.some((a) => a.at === this.now() && a.command === name && a.outcome === 'conflict')) {
          this.log(actor, name, `Rejected: ${e.message}`, e.status === 409 ? 'conflict' : 'rejected');
        }
      }
      throw e;
    }
  }

  private log(actor: Actor, command: string, summary: string, outcome: AuditEntry['outcome'], entity?: string, write?: string) {
    this.s.audit.push({ id: this.id('evt'), at: this.now(), actorId: actor.id, actorName: actor.name, command, summary, outcome, entity, write });
  }

  private id(prefix: string) {
    return `${prefix}-${(this.s.seq++).toString(36).padStart(3, '0')}`;
  }

  private req(id: string) {
    const r = this.s.requests.find((x) => x.id === id);
    if (!r) throw notFound('Request');
    return r;
  }
  private trip(id: string) {
    const t = this.s.trips.find((x) => x.id === id);
    if (!t) throw notFound('Trip');
    return t;
  }
  private offer(id: string) {
    const o = this.s.offers.find((x) => x.id === id);
    if (!o) throw notFound('Offer');
    return o;
  }
  private lot(id: string) {
    const l = this.s.lots.find((x) => x.id === id);
    if (!l) throw notFound('Surplus lot');
    return l;
  }
  private vol(id: string) {
    const v = this.s.volunteers.find((x) => x.id === id);
    if (!v) throw notFound('Volunteer');
    return v;
  }
  private shelter(id: string): Shelter {
    const s = SHELTERS.find((x) => x.id === id);
    if (!s) throw notFound('Shelter');
    return s;
  }
  private place(id: string): Place {
    const p = [HUB, ...SHELTER_PLACES].find((x) => x.id === id);
    if (!p) throw notFound('Place');
    return p;
  }
  private shelterName(id: string) {
    return this.shelter(id).name;
  }
}

const SYSTEM: Actor = { id: 'system', role: 'hub', name: 'Dispatcher' };

function forbidden() {
  return new ApiError({ status: 403, code: 'FORBIDDEN', message: 'Your role cannot do that.' });
}
function notFound(what: string) {
  return new ApiError({ status: 404, code: 'NOT_FOUND', message: `${what} not found.` });
}
function conflict(message: string, current: unknown) {
  return new ApiError({ status: 409, code: 'CONFLICT', message, current: clone(current) });
}
function lerp(a: Point, b: Point, t: number): Point {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}
function clock(ms: number) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
