/**
 * Blankit API contract (front-end view).
 *
 * This file is the shared contract with the AWS backend (API Gateway HTTP API →
 * Lambda → DynamoDB). The mock engine in src/mock implements the same contract
 * in memory so every flow can be built and demoed before the stack is deployed.
 * Times are epoch milliseconds from the SERVER clock; the client never decides
 * expiry, it only displays countdowns.
 */

export type Role = 'shelter' | 'volunteer' | 'hub';

export interface Actor {
  id: string;
  role: Role;
  name: string;
  /** Set for shelter actors. */
  shelterId?: string;
  /** Set for volunteer actors. */
  volunteerId?: string;
}

export interface Point {
  x: number;
  y: number;
}

export interface Place extends Point {
  id: string;
  kind: 'hub' | 'shelter';
  name: string;
  area: string;
}

export interface Shelter {
  id: string;
  name: string;
  area: string;
  placeId: string;
  verified: true;
}

export interface ReceivingWindow {
  start: number;
  end: number;
}

export type RequestStatus =
  | 'DRAFT' // saved, not yet confirmed by the shelter
  | 'NEEDS_RECONFIRM' // confirmation stale or expired; pickup is blocked
  | 'QUEUED' // confirmed, waiting for stock or an eligible volunteer
  | 'MATCHING' // an offer is out to a volunteer (inventory held)
  | 'ASSIGNED' // volunteer accepted, stock reserved at hub
  | 'IN_TRANSIT' // units are on a vehicle heading here
  | 'DELIVERED'
  | 'PARTIAL' // some delivered, remainder still open
  | 'CANCELLED';

export interface BlanketRequest {
  id: string;
  shelterId: string;
  version: number;
  status: RequestStatus;
  source: 'regular' | 'surplus' | 'fallback';
  /** Target quantity needed by the deadline. */
  target: number;
  /** Physical usable stock on hand at the shelter. */
  onHand: number;
  /** Confirmed inbound from outside Blankit, arriving before the deadline. */
  externalInbound: number;
  /** Inbound derived from active Blankit deliveries (never typed by the shelter). */
  systemInbound: number;
  /** target − onHand − externalInbound − systemInbound, floored at 0. */
  netNeed: number;
  /** Quantity the shelter explicitly confirmed for this request. */
  quantity: number;
  /** Units on an active trip for this request (reserved or carried). */
  committed: number;
  delivered: number;
  window: ReceivingWindow;
  confirmedAt?: number;
  confirmationExpiresAt?: number;
  /** Quantity >= bulk threshold: needs manual receiving-contact confirmation before loading. */
  bulk: boolean;
  bulkContactConfirmed: boolean;
  /** Set when a large reduction needs human review of the remainder. */
  bulkReview?: { from: number; to: number; at: number };
  originOfferId?: string;
  createdAt: number;
  updatedAt: number;
}

export type VolunteerState = 'available' | 'offered' | 'on_trip' | 'cooldown' | 'off_shift';

export interface Volunteer {
  id: string;
  name: string;
  capacity: number;
  position: Point;
  state: VolunteerState;
  tripsToday: number;
  /** Completed trips in the current back-to-back pair (0 or 1). */
  pairCount: number;
  cooldownUntil?: number;
  activeTripId?: string;
  pendingOfferId?: string;
  onShift: boolean;
}

export type StopKind = 'pickup' | 'drop' | 'return';
export type StopStatus = 'pending' | 'done' | 'skipped';

export interface TripStop {
  id: string;
  kind: StopKind;
  placeId: string;
  shelterId?: string;
  requestId?: string;
  /** Units allocated to this stop (drops) or expected back (return). */
  allocated: number;
  /** Units the shelter actually acknowledged (drops) or the hub checked in (return). */
  actual?: number;
  status: StopStatus;
  addedByDetour?: boolean;
}

export type TripStatus =
  | 'RESERVED' // accepted, stock reserved at hub, not yet loaded
  | 'LOADED' // checked out at hub; volunteer has custody
  | 'RETURNING' // nothing left to drop, heading to hub
  | 'COMPLETED'
  | 'CANCELLED';

export interface Trip {
  id: string;
  volunteerId: string;
  status: TripStatus;
  version: number;
  routeRevision: number;
  stops: TripStop[];
  /** Index of the next stop to service. */
  nextStop: number;
  /** Simulated vehicle position. */
  position: Point;
  /** Where the leg started (previous stop or the volunteer's start). */
  legFrom: Point;
  /** 0 = just left, 0.5 = mid-route, 1 = arrived at the next stop. Simulated. */
  progress: number;
  /** Planned core quantity (sum of confirmed drops at dispatch time). */
  core: number;
  /** Buffer extras loaded on top of core. */
  buffer: number;
  /** Units reserved at the hub before pickup. */
  reserved: number;
  /** Units physically on the vehicle. */
  custody: number;
  /** Units delivered across all drops on this trip. */
  delivered: number;
  /** Units checked back in at the hub. */
  returned: number;
  surplusLotId?: string;
  createdAt: number;
  loadedAt?: number;
  completedAt?: number;
}

export type OfferStatus = 'PENDING' | 'ACCEPTED' | 'DECLINED' | 'EXPIRED' | 'WITHDRAWN';

export interface CandidateReason {
  volunteerId: string;
  name: string;
  eligible: boolean;
  /** Minutes volunteer → hub. */
  toHub?: number;
  /** Minutes hub → shelter. */
  toShelter?: number;
  total?: number;
  rank?: number;
  tripsToday: number;
  reason: string;
}

/** A job offer to one volunteer: inventory and the volunteer slot are on a short hold. */
export interface JobOffer {
  id: string;
  kind: 'job';
  version: number;
  status: OfferStatus;
  volunteerId: string;
  requestId: string;
  shelterId: string;
  quantity: number;
  buffer: number;
  issuedAt: number;
  expiresAt: number;
  ranking: CandidateReason[];
  resolvedAt?: number;
  resolution?: string;
}

/** Spare stock on a moving vehicle. */
export interface SurplusLot {
  id: string;
  tripId: string;
  /** Spare units on the vehicle that are not promised to anyone. */
  unallocated: number;
  /** Units held by a pending detour offer. */
  held: number;
  /** Units assigned to an accepted detour drop. */
  assigned: number;
  status: 'OPEN' | 'HELD' | 'CLOSED';
  /** Large-reduction lot: never broadcast; return path + review flag only. */
  bulkReview: boolean;
  createdAt: number;
  /** Shelter-facing popup expiry. */
  publishUntil: number;
  reason: string;
}

/** What a shelter sees in the surplus popup. */
export interface SurplusOpportunity {
  lotId: string;
  tripId: string;
  shelterId: string;
  available: number;
  detourMinutes: number;
  baselineMinutes: number;
  viaMinutes: number;
  publishUntil: number;
  volunteerName: string;
}

/** Detour offer to the carrying volunteer after a shelter claims surplus. */
export interface DetourOffer {
  id: string;
  kind: 'detour';
  version: number;
  status: OfferStatus;
  lotId: string;
  tripId: string;
  volunteerId: string;
  shelterId: string;
  quantity: number;
  fallbackOptIn: boolean;
  detourMinutes: number;
  baselineMinutes: number;
  viaMinutes: number;
  routeRevisionAtIssue: number;
  issuedAt: number;
  expiresAt: number;
  resolvedAt?: number;
  resolution?: string;
  /** Deterministic id of the regular request created on fallback, if any. */
  fallbackRequestId?: string;
}

export type Offer = JobOffer | DetourOffer;

export interface HubInventory {
  item: 'blanket';
  initial: number;
  adjustments: number;
  /** On the shelf and not promised. */
  free: number;
  /** On the shelf, held for a pending job offer. */
  held: number;
  /** On the shelf, reserved for an accepted trip. */
  reserved: number;
  /** Totals derived from trips, for the ledger. */
  onVehicles: number;
  delivered: number;
  returnedToday: number;
}

export interface AuditEntry {
  id: string;
  at: number;
  actorId: string;
  actorName: string;
  command: string;
  summary: string;
  outcome: 'ok' | 'conflict' | 'rejected' | 'system';
  entity?: string;
  /** DynamoDB write the backend performs for this transition (shown in demo). */
  write?: string;
}

export interface Config {
  cooldownMinutes: number;
  bulkThreshold: number;
  jobOfferSeconds: number;
  detourOfferSeconds: number;
  detourMaxMinutes: number;
  surplusPublishMinutes: number;
  confirmationTtlMinutes: number;
  stopHandlingMinutes: number;
}

export interface Board {
  serverTime: number;
  config: Config;
  hub: Place;
  places: Place[];
  shelters: Shelter[];
  inventory: HubInventory;
  requests: BlanketRequest[];
  volunteers: Volunteer[];
  trips: Trip[];
  offers: Offer[];
  lots: SurplusLot[];
  audit: AuditEntry[];
  invariant: { ok: boolean; hub: number; onVehicles: number; delivered: number; expected: number };
}

/* ---------- Commands ---------- */

export interface CommandMeta {
  /** Unique per user intent; retries reuse it and get the original result. */
  idempotencyKey: string;
  expectedVersion?: number;
}

export interface RequestDraft {
  target: number;
  onHand: number;
  externalInbound: number;
  window: ReceivingWindow;
}

export interface ApiErrorBody {
  status: 400 | 403 | 404 | 409 | 422;
  code: string;
  message: string;
  /** Current server state of the entity on conflict. */
  current?: unknown;
}

export class ApiError extends Error {
  status: ApiErrorBody['status'];
  code: string;
  current?: unknown;
  constructor(body: ApiErrorBody) {
    super(body.message);
    this.status = body.status;
    this.code = body.code;
    this.current = body.current;
  }
}
