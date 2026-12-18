import type { Actor, Board, CommandMeta, DetourOffer, Offer, RequestDraft, BlanketRequest, SurplusOpportunity, Trip, Volunteer } from './types';

/**
 * The one seam between the UI and the backend. `MockApi` runs the rules in the
 * browser; `HttpApi` calls the deployed API Gateway HTTP API. Every mutation
 * carries an idempotency key; edits carry the version the user was looking at.
 */
export interface BlankitApi {
  readonly mode: 'mock' | 'http';
  listActors(): Promise<Actor[]>;
  getBoard(actor: Actor): Promise<Board>;
  getSurplus(actor: Actor): Promise<SurplusOpportunity[]>;

  submitRequest(actor: Actor, input: { requestId?: string; draft: RequestDraft; confirm: boolean }, meta: CommandMeta): Promise<BlanketRequest>;
  reconfirm(actor: Actor, requestId: string, meta: CommandMeta): Promise<BlanketRequest>;
  cancelRequest(actor: Actor, requestId: string, meta: CommandMeta): Promise<BlanketRequest>;
  claimSurplus(actor: Actor, input: { lotId: string; quantity: number; fallbackOptIn: boolean }, meta: CommandMeta): Promise<DetourOffer>;

  respond(actor: Actor, offerId: string, answer: 'accept' | 'decline', meta: CommandMeta): Promise<Offer>;
  setShift(actor: Actor, onShift: boolean, meta: CommandMeta): Promise<Volunteer>;
  advance(actor: Actor, tripId: string, meta: CommandMeta): Promise<Trip>;
  confirmDropoff(actor: Actor, input: { tripId: string; stopId: string; accepted: number; routeRevision: number }, meta: CommandMeta): Promise<Trip>;

  checkout(actor: Actor, input: { tripId: string; quantity: number; expectedRouteRevision: number; bulkContactConfirmed?: boolean }, meta: CommandMeta): Promise<Trip>;
  checkin(actor: Actor, input: { tripId: string; quantity: number }, meta: CommandMeta): Promise<Trip>;
  confirmBulkContact(actor: Actor, requestId: string, meta: CommandMeta): Promise<BlanketRequest>;

  /** Demo controls. Only the mock implements the clock; the real API exposes reset to the hub role only. */
  demo: {
    reset(actor: Actor): Promise<void>;
    advanceClock?(minutes: number): Promise<void>;
    raceAtDeadline?(actor: Actor, offerId: string): Promise<string>;
    loadScenario?(id: 'fresh' | 'surplus' | 'detour'): Promise<void>;
  };
}

export const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
