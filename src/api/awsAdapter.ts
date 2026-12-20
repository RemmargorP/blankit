import { project, REGIONS } from '../map/regions';
import type {
  Actor,
  AuditEntry,
  BlanketRequest,
  Board,
  CandidateReason,
  Config,
  DetourOffer,
  HubStock,
  JobOffer,
  Offer,
  OfferStatus,
  Place,
  Point,
  RequestStatus,
  Role,
  SurplusLot,
  SurplusOpportunity,
  Trip,
  TripStop,
  Volunteer,
} from './types';

/**
 * Translates the AWS backend's responses (backend/src) into the view model the
 * screens read. Pure functions, no network, so it can be tested on its own.
 * Backend quirks stay in this file: seconds vs milliseconds, job offers stored
 * as trips, and surplus claims stored as requests.
 */

/* ---------- What the backend sends ---------- */

interface Located {
  location: Point;
  latitudeE6?: number;
  longitudeE6?: number;
}
export interface RawHub extends Located {
  hubId: string;
  name?: string;
  hubType?: 'central' | 'subhub';
  available: number;
  reserved: number;
  maxStock?: number;
  travelMinutesPerGridUnit?: number;
}
export interface RawShelter extends Located {
  shelterId: string;
  name?: string;
  serviceHubId?: string;
}
export interface RawVolunteer extends Located {
  volunteerId: string;
  name?: string;
  capacity: number;
  availability: 'available' | 'busy' | 'unavailable';
  consecutiveTrips?: number;
  cooldownUntil?: number;
  tripsToday?: number;
  onShift?: boolean;
  activeTripId?: string;
  displayPosition?: { latitudeE6: number; longitudeE6: number };
}
export interface RawDecision {
  volunteerId: string;
  tripsToday: number;
  eligible: boolean;
  reason: string;
  rank?: number;
  hubId?: string;
  travelMinutes?: number;
}
export interface RawRequest {
  requestId: string;
  shelterId: string;
  blanketsNeeded: number;
  blanketsOnHand: number;
  blanketsDelivered?: number;
  incomingDeliveries?: { quantity: number; expectedAt: string }[];
  neededBy: string;
  receivingStartsAt: string;
  receivingEndsAt: string;
  /** Still to deliver: need − on hand − incoming − already delivered. */
  shortage: number;
  status: string;
  version: number;
  confirmedAt?: number;
  phoneConfirmedAt?: number;
  tripId?: string | null;
  hubId?: string | null;
  volunteerId?: string | null;
  activeOfferId?: string | null;
  autoDispatch?: boolean;
  dispatchDecisions?: RawDecision[];
  urgent?: boolean;
  restockFor?: string;
}
/** A nearby shelter's own blankets for an urgent delivery (urgent.py). */
export interface RawHelp {
  helpId: string;
  shelterId: string;
  quantity: number;
  status: 'to_collect' | 'collected' | 'delivered' | 'cancelled';
}
export interface RawTrip {
  tripId: string;
  requestId: string;
  shelterId: string;
  hubId: string;
  volunteerId: string;
  reservedQuantity: number;
  status: string;
  jobStatus?: string;
  /** Drivers who tied and were asked together, and those of them who said no. */
  askedVolunteerIds?: string[];
  declinedVolunteerIds?: string[];
  jobExpiresAt?: number;
  decidedAt?: number;
  legStartedAt?: number;
  /** Seconds skipped with the Drive button. */
  legShift?: number;
  version?: number;
  pickedUpQuantity?: number;
  onBoardQuantity?: number;
  deliveredQuantity?: number;
  returnedQuantity?: number;
  detourReservedQuantity?: number;
  activeOfferId?: string | null;
  collectedQuantity?: number;
  helps?: RawHelp[];
}
export interface RawOffer {
  offerId: string;
  tripId: string;
  shelterId: string;
  targetRequestId: string;
  quantity: number;
  remainingQuantity?: number;
  requeueOnFailure: boolean;
  status: string;
  addedMinutes: number;
  expiresAt: number;
  decidedAt?: number;
  version?: number;
  position: Point;
}
export interface RawBoard {
  serverTime: number;
  actor: { role: Role; entityId: string; admin?: boolean };
  hubs: RawHub[];
  shelters: RawShelter[];
  volunteers: RawVolunteer[];
  requests: RawRequest[];
  trips: RawTrip[];
  offers: RawOffer[];
  stockAsks?: { askId: string; hubId: string; quantity: number; status: string; createdAt: number }[];
  hubOverview?: Record<string, { available: number; reserved: number; shortage: number }>;
}
export interface RawSurplus {
  tripId: string;
  quantity: number;
  addedMinutes: number;
}
export interface RawEvent {
  eventId: string;
  at: number;
  actor: { role: string; entityId: string };
  action: string;
  httpStatus: number;
  requestId?: string;
  tripId?: string;
  offerId?: string;
}

/** Timings the backend enforces (trips.py, dispatch.py, detours.py). Display only. */
export const AWS_CONFIG: Config = {
  cooldownMinutes: 15,
  bulkThreshold: 100,
  jobOfferSeconds: 180,
  detourOfferSeconds: 180,
  detourMaxMinutes: 5,
  surplusPublishMinutes: 0,
  confirmationTtlMinutes: 15,
  stopHandlingMinutes: 0,
};

const ms = (seconds: number | undefined) => (seconds ? seconds * 1000 : undefined);
const sum = <T>(xs: T[], f: (x: T) => number) => xs.reduce((n, x) => n + f(x), 0);

/* ---------- Offer ids ---------- */

/** A job offer is a trip awaiting acceptance; a detour offer lives under its trip. */
export const jobOfferId = (tripId: string) => `job/${tripId}`;
export const detourOfferId = (tripId: string, offerId: string) => `detour/${tripId}/${offerId}`;
export function offerPath(id: string, answer: 'accept' | 'decline') {
  const [kind, tripId, offerId] = id.split('/');
  return kind === 'job' ? `/trips/${tripId}/${answer}` : `/trips/${tripId}/offers/${offerId}/${answer}`;
}
export const stopOfferId = (stopId: string) => stopId.split(':detour:')[1] as string | undefined;

/* ---------- People ---------- */

export function actorFrom(role: Role, entityId: string, name: string, main = false, admin = false): Actor {
  return {
    id: entityId,
    role,
    name,
    ...(main ? { main } : {}),
    ...(admin ? { admin } : {}),
    ...(role === 'hub' ? { hubId: entityId } : role === 'shelter' ? { shelterId: entityId } : { volunteerId: entityId }),
  };
}

/** Older demo data has ids but no names: "hub-a" reads as "Hub A". */
const readable = (id: string) => id.split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');

export function nameOf(raw: RawBoard, role: Role, id: string): string {
  const hub = raw.hubs.find((h) => h.hubId === id);
  if (role === 'hub') return `${hub?.name ?? readable(id)}${hub?.hubType === 'central' ? ' (main)' : ''}`;
  const found = role === 'shelter' ? raw.shelters.find((s) => s.shelterId === id) : raw.volunteers.find((v) => v.volunteerId === id);
  return found?.name ?? readable(id);
}

function withNames(raw: RawBoard) {
  return {
    ...raw,
    hubs: raw.hubs.map((h) => ({ ...h, name: nameOf(raw, 'hub', h.hubId) })),
    shelters: raw.shelters.map((s) => ({ ...s, name: nameOf(raw, 'shelter', s.shelterId) })),
    volunteers: raw.volunteers.map((v) => ({ ...v, name: nameOf(raw, 'volunteer', v.volunteerId) })),
  };
}

/* ---------- Map positions ---------- */

/** Real coordinates when the demo has them; older demo data only has a grid, which is fitted to the map. */
function locator(raw: RawBoard) {
  const all: Located[] = [...raw.hubs, ...raw.shelters, ...raw.volunteers];
  const real = all.length > 0 && all.every((x) => x.latitudeE6 !== undefined && x.longitudeE6 !== undefined);
  const geo = (lat: number, lon: number) => project('delhi', lat / 1e6, lon / 1e6);
  if (real) return { real, geo, at: (x: Located) => geo(x.latitudeE6!, x.longitudeE6!) };
  const xs = all.map((a) => a.location.x);
  const ys = all.map((a) => a.location.y);
  const [x0, y0] = [Math.min(...xs), Math.min(...ys)];
  const scale = Math.min(620 / Math.max(1, Math.max(...xs) - x0), 420 / Math.max(1, Math.max(...ys) - y0));
  return { real, geo, at: (x: Located) => ({ x: 190 + (x.location.x - x0) * scale, y: 590 - (x.location.y - y0) * scale }) };
}

const gridUnits = (a: Point, b: Point) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

/* ---------- Dispatch reasons ---------- */

function friendlyReason(d: RawDecision, volunteer: RawVolunteer | undefined): string {
  const trips = `${d.tripsToday} trip${d.tripsToday === 1 ? '' : 's'} today`;
  if (d.eligible) {
    return volunteer ? `${trips}, carries ${volunteer.capacity}` : trips;
  }
  const known: Record<string, string> = {
    'already offered this round': 'Already asked for this request',
    'off shift': 'Off shift',
    'busy or unavailable': 'On another trip, or unavailable',
    cooldown: 'Resting after two trips',
    'insufficient carrying capacity': volunteer ? `Carries only ${volunteer.capacity}` : 'Can’t carry this many',
    'no hub has enough stock': 'The serving hub doesn’t have enough stock',
    'cannot meet receiving deadline': 'Arrives after the window closes',
  };
  return known[d.reason] ?? d.reason;
}

/** Who a held trip is waiting for. Once it is accepted, that is only its driver. */
const askedFor = (t: RawTrip) => (t.status === 'awaiting_acceptance' && t.askedVolunteerIds ? t.askedVolunteerIds.filter((id) => !t.declinedVolunteerIds?.includes(id)) : [t.volunteerId]);

/* ---------- Requests ---------- */

const REQUEST_STATUS: Record<string, RequestStatus> = {
  pending_dispatch: 'QUEUED',
  awaiting_acceptance: 'MATCHING',
  assigned: 'ASSIGNED',
  out_for_delivery: 'IN_TRANSIT',
  detour_assigned: 'IN_TRANSIT',
  partially_delivered: 'PARTIAL',
  delivery_incomplete: 'PARTIAL',
  delivered: 'DELIVERED',
  no_shortage: 'DELIVERED',
  cancelled: 'CANCELLED',
};

/** Claims that are still undecided, or ended without opting in, are shown as offers, not as requests. */
const CLAIM_ONLY = new Set(['awaiting_volunteer', 'detour_unassigned']);

const JOB_STATUS: Record<string, OfferStatus> = { pending: 'PENDING', accepted: 'ACCEPTED', declined: 'DECLINED', expired: 'EXPIRED', cancelled: 'WITHDRAWN' };
const DETOUR_STATUS: Record<string, OfferStatus> = { pending: 'PENDING', accepted: 'ACCEPTED', completed: 'ACCEPTED', declined: 'DECLINED', expired: 'EXPIRED' };

/* ---------- Board ---------- */

export function toBoard(response: RawBoard, actor: Actor): Board {
  const raw = withNames(response);
  const now = raw.serverTime;
  const loc = locator(raw);
  const hubById = new Map(raw.hubs.map((h) => [h.hubId, h]));
  const shelterById = new Map(raw.shelters.map((s) => [s.shelterId, s]));
  const volunteerById = new Map(raw.volunteers.map((v) => [v.volunteerId, v]));
  const requestById = new Map(raw.requests.map((r) => [r.requestId, r]));
  const perUnit = (hubId: string) => hubById.get(hubId)?.travelMinutesPerGridUnit ?? 2;
  const servingHub = (s: RawShelter) =>
    s.serviceHubId ?? [...raw.hubs].sort((a, b) => gridUnits(a.location, s.location) - gridUnits(b.location, s.location))[0]?.hubId;

  const hubs: Place[] = raw.hubs.map((h) => ({ id: h.hubId, kind: 'hub', name: h.name, area: h.hubType === 'central' ? 'Central hub' : 'Delivery hub', ...loc.at(h) }));
  const shelterPlaces: Place[] = raw.shelters.map((s) => ({ id: s.shelterId, kind: 'shelter', name: s.name, area: `Served by ${hubById.get(servingHub(s))?.name ?? 'the hub'}`, ...loc.at(s) }));
  const places = [...hubs, ...shelterPlaces];
  const placeById = new Map(places.map((p) => [p.id, p]));

  const ranking = (list: RawDecision[] | undefined, shelterId: string): CandidateReason[] =>
    (list ?? []).map((d) => {
      const v = volunteerById.get(d.volunteerId);
      const hub = d.hubId ? hubById.get(d.hubId) : undefined;
      const shelter = shelterById.get(shelterId);
      const toShelter = hub && shelter ? gridUnits(hub.location, shelter.location) * perUnit(hub.hubId) : undefined;
      return {
        volunteerId: d.volunteerId,
        name: v?.name ?? d.volunteerId,
        eligible: d.eligible,
        rank: d.rank,
        tripsToday: d.tripsToday,
        total: d.travelMinutes,
        toShelter,
        toHub: d.travelMinutes !== undefined && toShelter !== undefined ? d.travelMinutes - toShelter : undefined,
        reason: friendlyReason(d, v),
      };
    });

  /* Offers */
  const jobs: JobOffer[] = raw.trips
    .filter((t) => t.jobStatus && t.jobExpiresAt)
    .map((t) => {
      const r = requestById.get(t.requestId);
      const current = r?.tripId === t.tripId ? r?.dispatchDecisions : undefined;
      const status = JOB_STATUS[t.jobStatus!] ?? 'WITHDRAWN';
      return {
        id: jobOfferId(t.tripId),
        kind: 'job',
        version: t.version ?? 1,
        status,
        volunteerId: t.volunteerId,
        requestId: t.requestId,
        shelterId: t.shelterId,
        hubId: t.hubId,
        quantity: t.reservedQuantity,
        buffer: 0,
        issuedAt: (t.jobExpiresAt! - AWS_CONFIG.jobOfferSeconds) * 1000,
        expiresAt: t.jobExpiresAt! * 1000,
        askedIds: askedFor(t),
        ranking: ranking(current, t.shelterId),
        resolvedAt: ms(t.decidedAt),
      };
    });

  const detours: DetourOffer[] = raw.offers.map((o) => {
    const t = raw.trips.find((x) => x.tripId === o.tripId);
    const hub = t && hubById.get(t.hubId);
    const primary = t && requestById.get(t.requestId);
    const first = t && primary?.shortage ? shelterById.get(t.shelterId) : undefined;
    const rate = t ? perUnit(t.hubId) : 1;
    const v = t && volunteerById.get(t.volunteerId);
    // The time that matters to the driver: from their last stop, past any drop still to make, to the hub.
    const start = v?.location ?? o.position;
    const baseline = hub ? (first ? gridUnits(start, first.location) + gridUnits(first.location, hub.location) : gridUnits(start, hub.location)) * rate : 0;
    const status = DETOUR_STATUS[o.status] ?? 'WITHDRAWN';
    return {
      id: detourOfferId(o.tripId, o.offerId),
      kind: 'detour',
      version: o.version ?? 1,
      status,
      lotId: o.tripId,
      tripId: o.tripId,
      volunteerId: t?.volunteerId ?? '',
      shelterId: o.shelterId,
      quantity: o.quantity,
      fallbackOptIn: o.requeueOnFailure,
      detourMinutes: o.addedMinutes,
      baselineMinutes: baseline,
      viaMinutes: baseline + o.addedMinutes,
      routeRevisionAtIssue: 1,
      issuedAt: (o.expiresAt - AWS_CONFIG.detourOfferSeconds) * 1000,
      expiresAt: o.expiresAt * 1000,
      resolvedAt: ms(o.decidedAt),
      fallbackRequestId: o.requeueOnFailure && (status === 'DECLINED' || status === 'EXPIRED') ? o.targetRequestId : undefined,
    };
  });
  const offers: Offer[] = [...jobs, ...detours].sort((a, b) => a.issuedAt - b.issuedAt);

  /* Trips */
  const lots: SurplusLot[] = [];
  const trips: Trip[] = raw.trips
    .filter((t) => ['reserved', 'out_for_delivery', 'completed'].includes(t.status))
    .map((t) => {
      const r = requestById.get(t.requestId);
      const v = volunteerById.get(t.volunteerId);
      const hub = hubById.get(t.hubId)!;
      const custody = t.onBoardQuantity ?? 0;
      const loaded = t.status !== 'reserved';
      const completed = t.status === 'completed';
      const taken = raw.offers.filter((o) => o.tripId === t.tripId && (o.status === 'accepted' || o.status === 'completed')).sort((a, b) => (a.decidedAt ?? 0) - (b.decidedAt ?? 0));
      const left = (o: RawOffer) => (o.status === 'completed' ? 0 : (o.remainingQuantity ?? o.quantity));
      const detourDelivered = sum(taken, (o) => o.quantity - left(o));
      const dropped = r ? (r.blanketsDelivered ?? 0) : Math.max(0, (t.deliveredQuantity ?? 0) - detourDelivered);
      const owed = r ? r.shortage : loaded ? 0 : t.reservedQuantity;

      // Before loading: what the hub may hand over (trips.py pickup: shortage + 5%, at most 10 spare).
      const core = loaded ? Math.min(t.pickedUpQuantity ?? 0, owed + dropped) : Math.min(t.reservedQuantity, owed);
      const buffer = loaded
        ? Math.max(0, (t.pickedUpQuantity ?? 0) - core)
        : Math.max(0, Math.min(Math.floor(core / 20), 10, (v?.capacity ?? core) - core, hub.available + t.reservedQuantity - core));

      const dropPending = !completed && dropped === 0 && owed > 0 && r?.status !== 'cancelled';
      const dropAllocated = dropPending ? (loaded ? Math.min(owed, custody - (t.detourReservedQuantity ?? 0)) : core) : 0;
      /* Blankets from nearby shelters: first if everything fits, otherwise after the drop-off. */
      const helps = (t.helps ?? []).filter((h) => h.status !== 'cancelled');
      const toCollect = completed ? [] : helps.filter((h) => h.status === 'to_collect');
      const coming = sum(toCollect, (h) => h.quantity);
      const free = custody - (t.detourReservedQuantity ?? 0);
      const fits = custody + coming <= (v?.capacity ?? custody + coming);
      const collects = [...helps.filter((h) => !toCollect.includes(h)), ...toCollect].map<TripStop>((h) => ({
        id: `${t.tripId}:collect:${h.helpId}`,
        kind: 'collect',
        placeId: h.shelterId,
        shelterId: h.shelterId,
        helpId: h.helpId,
        allocated: h.quantity,
        actual: toCollect.includes(h) ? undefined : h.quantity,
        status: toCollect.includes(h) ? 'pending' : 'done',
      }));
      const dropAgain = !completed && owed > 0 && r?.status !== 'cancelled' && (coming > 0 || helps.some((h) => h.status === 'collected'));
      const second = dropPending ? (fits ? 0 : Math.min(owed - dropAllocated, coming)) : dropAgain ? Math.min(owed, free + coming) : 0;
      const collectFirst = helps.length > 0 && second === 0;

      const firstDrop: TripStop = {
        id: `${t.tripId}:drop`,
        kind: 'drop',
        placeId: t.shelterId,
        shelterId: t.shelterId,
        requestId: t.requestId,
        allocated: dropPending ? (fits ? Math.min(owed, dropAllocated + coming) : dropAllocated) : dropped,
        actual: dropped || undefined,
        status: dropPending ? 'pending' : dropped > 0 ? 'done' : 'skipped',
      };
      const stops: TripStop[] = [
        { id: `${t.tripId}:pickup`, kind: 'pickup', placeId: t.hubId, allocated: loaded ? (t.pickedUpQuantity ?? 0) : core, actual: t.pickedUpQuantity, status: loaded ? 'done' : 'pending' },
        ...(collectFirst ? [...collects, firstDrop] : [firstDrop, ...collects]),
        ...(second > 0 ? [{ ...firstDrop, id: `${t.tripId}:drop2`, allocated: second, actual: undefined, status: 'pending' as const }] : []),
        ...taken.map<TripStop>((o) => ({
          id: `${t.tripId}:detour:${o.offerId}`,
          kind: 'drop',
          placeId: o.shelterId,
          shelterId: o.shelterId,
          requestId: o.targetRequestId,
          allocated: left(o) || o.quantity,
          actual: o.quantity - left(o) || undefined,
          status: left(o) > 0 && !completed ? 'pending' : 'done',
          addedByDetour: true,
        })),
      ];
      const promised = sum(stops.filter((s) => s.kind === 'drop' && s.status === 'pending'), (s) => s.allocated);
      stops.push({ id: `${t.tripId}:return`, kind: 'return', placeId: t.hubId, allocated: completed ? (t.returnedQuantity ?? 0) : loaded ? Math.max(0, custody + coming - promised) : 0, actual: completed ? (t.returnedQuantity ?? 0) : undefined, status: completed ? 'done' : 'pending' });
      const nextStop = completed ? stops.length : stops.findIndex((s) => s.status === 'pending');
      const next = stops[nextStop] as TripStop | undefined;

      // The backend has no GPS: movement is the time since the last confirmed stop (board.py map_positions).
      const from: Point = v ? loc.at(v) : placeById.get(t.hubId)!;
      let started = t.legStartedAt ?? t.decidedAt;
      const viaOffer = next && taken.find((o) => next.id.endsWith(o.offerId));
      if (started && viaOffer?.decidedAt) started = Math.max(started, viaOffer.decidedAt);
      const target = next && (next.kind === 'drop' || next.kind === 'collect' ? shelterById.get(next.placeId) : hubById.get(next.placeId));
      const legMinutes = v && target ? gridUnits(v.location, target.location) * perUnit(t.hubId) : 0;
      const progress = !next || !started || legMinutes === 0 ? 1 : Math.max(0, Math.min(1, (now / 1000 - started + (t.legShift ?? 0)) / (legMinutes * 60)));
      const to = next ? placeById.get(next.placeId)! : from;

      const held = detours.find((o) => o.tripId === t.tripId && o.status === 'PENDING');
      const spare = custody - (r?.shortage ?? 0) - (t.detourReservedQuantity ?? 0);
      if (t.status === 'out_for_delivery' && spare > 0) {
        lots.push({ id: t.tripId, tripId: t.tripId, unallocated: spare - (held?.quantity ?? 0), held: held?.quantity ?? 0, assigned: t.detourReservedQuantity ?? 0, status: held ? 'HELD' : 'OPEN', bulkReview: false, createdAt: ms(t.legStartedAt) ?? now, publishUntil: now, reason: 'Spare on the vehicle' });
      }

      return {
        id: t.tripId,
        volunteerId: t.volunteerId,
        hubId: t.hubId,
        status: completed ? 'COMPLETED' : !loaded ? 'RESERVED' : next?.kind === 'return' ? 'RETURNING' : 'LOADED',
        version: t.version ?? 1,
        // Counts route changes the driver should notice: each added stop, and a dropped one.
        routeRevision: 1 + taken.length + helps.length + (firstDrop.status === 'skipped' ? 1 : 0),
        stops,
        nextStop,
        legFrom: from,
        progress,
        position: { x: from.x + (to.x - from.x) * progress, y: from.y + (to.y - from.y) * progress },
        etaMinutes: Math.ceil(legMinutes * (1 - progress)),
        core,
        buffer,
        reserved: core + buffer,
        custody,
        delivered: t.deliveredQuantity ?? 0,
        returned: t.returnedQuantity ?? 0,
        surplusLotId: t.tripId,
        createdAt: ms(t.decidedAt) ?? ms(t.jobExpiresAt) ?? now,
        loadedAt: loaded && !t.deliveredQuantity && !completed ? ms(t.legStartedAt) : undefined,
        completedAt: completed ? ms(t.legStartedAt) : undefined,
      };
    });
  const tripById = new Map(trips.map((t) => [t.id, t]));

  /* Requests */
  const requests: BlanketRequest[] = raw.requests
    .filter((r) => !CLAIM_ONLY.has(r.status))
    .map((r) => {
      const delivered = r.blanketsDelivered ?? 0;
      const claim = raw.offers.find((o) => o.targetRequestId === r.requestId);
      const inbound = sum((r.incomingDeliveries ?? []).filter((d) => Date.parse(d.expectedAt) <= Date.parse(r.neededBy)), (d) => d.quantity);
      const trip = r.tripId ? tripById.get(r.tripId) : undefined;
      const confirmedAt = ms(r.confirmedAt) ?? now;
      const staleAt = confirmedAt + AWS_CONFIG.confirmationTtlMinutes * 60_000;
      let status = REQUEST_STATUS[r.status] ?? 'QUEUED';
      if (status === 'ASSIGNED' && now > staleAt) status = 'NEEDS_RECONFIRM';
      // Part of it has arrived and the rest is still being fetched nearby.
      const fetching = !!trip && trip.status !== 'COMPLETED' && trip.stops.some((s) => s.kind === 'drop' && s.requestId === r.requestId && s.status === 'pending');
      if (r.status === 'partially_delivered' && fetching) status = 'IN_TRANSIT';
      const promised = trip && trip.status !== 'COMPLETED' ? sum(trip.stops.filter((s) => s.kind === 'collect' && s.status === 'pending'), (s) => s.allocated) : 0;
      const committed =
        r.status === 'assigned' ? Math.min(r.shortage, trip?.core ?? r.shortage) : r.status === 'detour_assigned' ? (claim?.remainingQuantity ?? r.shortage) : r.status === 'out_for_delivery' || fetching ? Math.min(r.shortage, (trip?.custody ?? r.shortage) + promised) : 0;
      const phoneOk = !!r.phoneConfirmedAt && now - r.phoneConfirmedAt * 1000 <= AWS_CONFIG.confirmationTtlMinutes * 60_000;
      return {
        id: r.requestId,
        shelterId: r.shelterId,
        version: r.version,
        status,
        source: !claim ? 'regular' : claim.status === 'accepted' || claim.status === 'completed' ? 'surplus' : 'fallback',
        target: r.blanketsNeeded,
        onHand: r.blanketsOnHand,
        externalInbound: inbound,
        systemInbound: 0,
        netNeed: Math.max(0, r.blanketsNeeded - r.blanketsOnHand - inbound),
        quantity: r.shortage + delivered,
        committed,
        delivered,
        window: { start: Date.parse(r.receivingStartsAt), end: Math.min(Date.parse(r.receivingEndsAt), Date.parse(r.neededBy)) },
        confirmedAt,
        confirmationExpiresAt: staleAt,
        bulk: r.shortage >= AWS_CONFIG.bulkThreshold,
        bulkContactConfirmed: phoneOk,
        createdAt: confirmedAt,
        updatedAt: confirmedAt,
        ranking: r.dispatchDecisions ? ranking(r.dispatchDecisions, r.shelterId) : undefined,
        urgent: !!r.urgent && status === 'IN_TRANSIT',
        restockFor: r.restockFor,
        needsDispatch: r.status === 'pending_dispatch' && !r.autoDispatch,
        locked: !!r.activeOfferId || r.status === 'delivery_incomplete' || trip?.status === 'COMPLETED',
      };
    });

  /* Volunteers */
  const volunteers: Volunteer[] = raw.volunteers.map((v) => {
    const mine = raw.trips.find((t) => askedFor(t).includes(v.volunteerId) && ['awaiting_acceptance', 'reserved', 'out_for_delivery'].includes(t.status));
    const resting = (v.cooldownUntil ?? 0) * 1000 > now;
    const onShift = v.onShift ?? v.availability !== 'unavailable';
    const offered = mine?.status === 'awaiting_acceptance';
    const active = mine && !offered ? tripById.get(mine.tripId) : undefined;
    return {
      id: v.volunteerId,
      name: v.name,
      capacity: v.capacity,
      position: active ? active.position : v.displayPosition ? loc.geo(v.displayPosition.latitudeE6, v.displayPosition.longitudeE6) : loc.at(v),
      state: offered ? 'offered' : active || v.availability === 'busy' ? 'on_trip' : !onShift ? 'off_shift' : resting ? 'cooldown' : 'available',
      tripsToday: v.tripsToday ?? 0,
      pairCount: v.consecutiveTrips ?? 0,
      cooldownUntil: resting ? ms(v.cooldownUntil) : undefined,
      activeTripId: active?.id,
      pendingOfferId: offered ? jobOfferId(mine!.tripId) : undefined,
      onShift,
    };
  });

  /* Stock. The central hub sees the whole network; other hubs see their own shelf. */
  const central = !!raw.hubOverview;
  const network: HubStock[] | undefined = raw.hubOverview && raw.hubs.map((h) => ({ hubId: h.hubId, name: h.name, central: h.hubType === 'central', free: h.available, reserved: h.reserved, shortage: raw.hubOverview![h.hubId]?.shortage ?? 0 }));
  const me = raw.actor.entityId;
  const ownHubId =
    actor.role === 'hub' ? me : actor.role === 'shelter' ? servingHub(shelterById.get(me)!) : (raw.trips.find((t) => t.volunteerId === me && t.status !== 'completed')?.hubId ?? raw.hubs[0]?.hubId);
  const counted = central ? raw.hubs : raw.hubs.filter((h) => h.hubId === ownHubId);
  const ours = raw.trips.filter((t) => counted.some((h) => h.hubId === t.hubId));
  const awaiting = sum(ours.filter((t) => t.status === 'awaiting_acceptance'), (t) => t.reservedQuantity);
  const waitingToLoad = sum(ours.filter((t) => t.status === 'reserved'), (t) => t.reservedQuantity);
  const free = sum(counted, (h) => h.available);
  const shelved = sum(counted, (h) => h.reserved);
  const onVehicles = sum(ours.filter((t) => t.status === 'out_for_delivery'), (t) => t.onBoardQuantity ?? 0);
  const delivered = sum(ours, (t) => t.deliveredQuantity ?? 0);
  const returned = sum(ours.filter((t) => t.legStartedAt && new Date(t.legStartedAt * 1000).toDateString() === new Date(now).toDateString()), (t) => t.returnedQuantity ?? 0);
  // Every loaded blanket must be delivered, returned or still aboard, and every reservation must belong to a trip.
  const balanced = ours.every((t) => (t.pickedUpQuantity ?? 0) + (t.collectedQuantity ?? 0) === (t.deliveredQuantity ?? 0) + (t.returnedQuantity ?? 0) + (t.onBoardQuantity ?? 0));

  return {
    serverTime: now,
    config: AWS_CONFIG,
    region: 'delhi',
    areaName: loc.real ? REGIONS.delhi.title : 'Demo network',
    hub: placeById.get(ownHubId) ?? hubs[0],
    hubs,
    shelves: raw.hubs.map((h) => {
      const theirs = raw.trips.filter((t) => t.hubId === h.hubId);
      const stock = h.available + h.reserved;
      return {
        hubId: h.hubId,
        name: h.name,
        main: h.hubType === 'central',
        stock,
        max: Math.max(h.maxStock ?? 0, stock),
        inTransit: sum(theirs.filter((t) => t.status === 'out_for_delivery'), (t) => t.onBoardQuantity ?? 0),
        delivered: sum(theirs, (t) => t.deliveredQuantity ?? 0),
      };
    }),
    asks: (raw.stockAsks ?? []).filter((a) => a.status === 'waiting').map((a) => ({ id: a.askId, hubId: a.hubId, quantity: a.quantity, createdAt: a.createdAt * 1000 })),
    network,
    places,
    shelters: raw.shelters.map((s) => ({ id: s.shelterId, name: s.name, area: placeById.get(s.shelterId)!.area, placeId: s.shelterId, hubId: servingHub(s), verified: true })),
    inventory: { item: 'blanket', initial: 0, adjustments: 0, free, held: awaiting, reserved: Math.max(0, shelved - awaiting), onVehicles, delivered, returnedToday: returned },
    requests,
    volunteers,
    trips,
    offers,
    lots,
    audit: [],
    invariant: { ok: actor.role !== 'hub' || (balanced && shelved === awaiting + waitingToLoad), hub: free + shelved, onVehicles, delivered },
  };
}

/* ---------- Surplus ---------- */

export function toSurplus(list: RawSurplus[], actor: Actor): SurplusOpportunity[] {
  return list.map((s) => ({ lotId: s.tripId, tripId: s.tripId, shelterId: actor.shelterId!, available: s.quantity, detourMinutes: s.addedMinutes, volunteerName: 'A volunteer' }));
}

/* ---------- Activity ---------- */

const ACTIONS: Record<string, string> = {
  'POST /requests': 'Asked for blankets',
  'PATCH /requests/{requestId}': 'Changed or cancelled a request',
  'POST /requests/{requestId}/auto-dispatch': 'Approved a request and started the search for a driver',
  'POST /requests/{requestId}/dispatch': 'Assigned a volunteer by hand',
  'POST /requests/{requestId}/confirm': 'Reconfirmed the need',
  'POST /trips/{tripId}/accept': 'Accepted a job',
  'POST /trips/{tripId}/decline': 'Declined a job',
  'POST /trips/{tripId}/pickup': 'Checked blankets out of the hub',
  'POST /trips/{tripId}/dropoffs': 'Confirmed a drop-off',
  'POST /trips/{tripId}/hub-check-in': 'Checked blankets back in',
  'POST /trips/{tripId}/offers': 'Asked for spare blankets',
  'POST /surplus/{tripId}/claim': 'Asked for spare blankets',
  'POST /trips/{tripId}/offers/{offerId}/accept': 'Accepted an extra stop',
  'POST /trips/{tripId}/offers/{offerId}/decline': 'Declined an extra stop',
  'PATCH /volunteers/me/shift': 'Changed shift status',
  'POST /volunteers/me/end-rest': 'Ended the rest early',
  'POST /urgent/{tripId}/help': 'Gave blankets to an urgent delivery',
  'POST /trips/{tripId}/advance': 'Drove on (simulated)',
  'POST /stock-asks': 'Hub asked for more blankets',
  'POST /stock-asks/{askId}/approve': 'Refilled a hub',
  'POST /stock-asks/{askId}/decline': 'Declined a hub refill',
  'POST /trips/{tripId}/collect': 'Collected blankets from a nearby shelter',
  'POST /central/stock': 'Received or moved hub stock',
  'detour expired': 'Extra stop timed out. Spare blankets go back to the hub.',
  'dispatch expired': 'Job offer timed out. The next volunteer is asked.',
};

/** What each call changes in DynamoDB when it succeeds (read from backend/src). */
const RECORDS: Record<string, string> = {
  'POST /requests': 'Put REQUEST',
  'PATCH /requests/{requestId}': 'Update REQUEST. If a trip is released: TRIP, HUB stock, VOLUNTEER',
  'POST /requests/{requestId}/auto-dispatch': 'If someone is free: Put TRIP, DISPATCH_EXPIRY. Update REQUEST, HUB stock, VOLUNTEER',
  'POST /requests/{requestId}/dispatch': 'Put TRIP. Update REQUEST, HUB stock, VOLUNTEER',
  'POST /requests/{requestId}/confirm': 'Update REQUEST',
  'POST /trips/{tripId}/accept': 'Update TRIP, REQUEST. Delete DISPATCH_EXPIRY',
  'POST /trips/{tripId}/decline': 'Update TRIP, REQUEST, HUB stock, VOLUNTEER. Delete DISPATCH_EXPIRY',
  'POST /trips/{tripId}/pickup': 'Update TRIP, REQUEST, HUB stock, VOLUNTEER. Put ACTION',
  'POST /trips/{tripId}/dropoffs': 'Update TRIP, REQUEST, VOLUNTEER. Put ACTION. On an extra stop also OFFER',
  'POST /trips/{tripId}/hub-check-in': 'Update TRIP, REQUEST, HUB stock, VOLUNTEER. Put ACTION',
  'POST /trips/{tripId}/offers': 'Put OFFER, DETOUR_EXPIRY. Update TRIP, REQUEST',
  'POST /surplus/{tripId}/claim': 'Put REQUEST, OFFER, DETOUR_EXPIRY. Update TRIP',
  'POST /trips/{tripId}/offers/{offerId}/accept': 'Update OFFER, TRIP, REQUEST. Delete DETOUR_EXPIRY',
  'POST /trips/{tripId}/offers/{offerId}/decline': 'Update OFFER, TRIP, REQUEST. Delete DETOUR_EXPIRY',
  'PATCH /volunteers/me/shift': 'Update VOLUNTEER',
  'POST /volunteers/me/end-rest': 'Update VOLUNTEER',
  'POST /urgent/{tripId}/help': 'Update TRIP',
  'POST /trips/{tripId}/advance': 'Update TRIP',
  'POST /stock-asks': 'Put CENTRAL ask',
  'POST /stock-asks/{askId}/approve': 'Update CENTRAL ask, HUB stock',
  'POST /stock-asks/{askId}/decline': 'Update CENTRAL ask',
  'POST /trips/{tripId}/collect': 'Update TRIP, VOLUNTEER. Put ACTION, REQUEST (restock)',
  'POST /central/stock': 'Put CENTRAL receipt. Update HUB stock',
};

/** Oldest first, like the mock's log. */
export function toAudit(events: RawEvent[], board: Board): AuditEntry[] {
  const who = (e: RawEvent) => board.places.find((p) => p.id === e.actor.entityId)?.name ?? board.volunteers.find((v) => v.id === e.actor.entityId)?.name ?? (e.actor.role === 'system' ? 'Dispatcher' : e.actor.entityId);
  const about = (e: RawEvent) => {
    // The log doesn't say which stop a drop-off was for, so don't guess.
    if (e.action.endsWith('/dropoffs')) return '';
    const extraStop = e.tripId && e.offerId ? board.offers.find((o) => o.id === detourOfferId(e.tripId!, e.offerId!)) : undefined;
    const trip = board.trips.find((t) => t.id === e.tripId);
    const shelterId = extraStop?.shelterId ?? board.requests.find((r) => r.id === e.requestId)?.shelterId ?? trip?.stops.find((s) => s.kind === 'drop')?.shelterId;
    const name = shelterId && shelterId !== e.actor.entityId ? board.shelters.find((s) => s.id === shelterId)?.name : undefined;
    return name ? ` · ${name}` : '';
  };
  return [...events]
    .sort((a, b) => a.at - b.at)
    .map((e) => {
      const outcome = e.actor.role === 'system' ? 'system' : e.httpStatus === 409 ? 'conflict' : e.httpStatus >= 400 ? 'rejected' : 'ok';
      const text = ACTIONS[e.action] ?? e.action;
      return {
        id: e.eventId,
        at: e.at * 1000,
        actorId: e.actor.entityId,
        actorName: who(e),
        command: '',
        summary: (outcome === 'conflict' || outcome === 'rejected' ? `Tried, but not applied: ${text.charAt(0).toLowerCase()}${text.slice(1)}` : text) + about(e),
        outcome,
        entity: e.requestId ?? e.tripId,
        write: e.actor.role === 'system' ? undefined : `${e.action} → ${e.httpStatus}`,
        records: e.httpStatus < 300 ? RECORDS[e.action] : undefined,
      };
    });
}
