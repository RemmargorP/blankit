import type { Actor, AuditEntry, Board, CommandMeta, RequestDraft, SurplusOpportunity, UrgentCall } from './types';

/**
 * The one seam between the UI and the backend. `MockApi` runs the rules in the
 * browser; `AwsApi` calls the API Gateway HTTP API. Every mutation
 * carries an idempotency key; edits carry the version the user was looking at.
 */
export interface BlankitApi {
  readonly mode: 'mock' | 'aws';
  /** Set when the backend needs people to sign in. */
  readonly auth?: BlankitAuth;
  listActors(): Promise<Actor[]>;
  getBoard(actor: Actor): Promise<Board>;
  /** The full log for the admin page. The mock returns it with the board. */
  getActivity?(board: Board): Promise<AuditEntry[]>;
  /** For a shelter: spare blankets it could take, and urgent needs it could help with. */
  getNearby(actor: Actor): Promise<{ surplus: SurplusOpportunity[]; urgent: UrgentCall[] }>;

  submitRequest(actor: Actor, input: { requestId?: string; draft: RequestDraft; confirm: boolean }, meta: CommandMeta): Promise<unknown>;
  reconfirm(actor: Actor, requestId: string, meta: CommandMeta): Promise<unknown>;
  cancelRequest(actor: Actor, requestId: string, meta: CommandMeta): Promise<unknown>;
  claimSurplus(actor: Actor, input: { lotId: string; quantity: number; fallbackOptIn: boolean }, meta: CommandMeta): Promise<unknown>;

  respond(actor: Actor, offerId: string, answer: 'accept' | 'decline', meta: CommandMeta): Promise<unknown>;
  setShift(actor: Actor, onShift: boolean, meta: CommandMeta): Promise<unknown>;
  /** A shelter gives some of its own blankets to an urgent delivery nearby. */
  promiseHelp?(actor: Actor, input: { tripId: string; quantity: number }, meta: CommandMeta): Promise<unknown>;
  /** The driver counts those blankets in. */
  collectHelp?(actor: Actor, input: { tripId: string; helpId: string; quantity: number }, meta: CommandMeta): Promise<unknown>;
  /** The driver takes jobs again before the rest is over. */
  endRest?(actor: Actor): Promise<unknown>;
  /** Simulated driving: first to halfway, then to the stop. */
  advance?(actor: Actor, tripId: string, meta: CommandMeta): Promise<unknown>;
  confirmDropoff(actor: Actor, input: { tripId: string; stopId: string; accepted: number; routeRevision: number }, meta: CommandMeta): Promise<unknown>;

  checkout(actor: Actor, input: { tripId: string; quantity: number; expectedRouteRevision: number; bulkContactConfirmed?: boolean }, meta: CommandMeta): Promise<unknown>;
  checkin(actor: Actor, input: { tripId: string; quantity: number }, meta: CommandMeta): Promise<unknown>;
  confirmBulkContact(actor: Actor, requestId: string, meta: CommandMeta): Promise<unknown>;
  /** The hub approves a request, which starts the search for a driver. */
  startDispatch?(actor: Actor, requestId: string): Promise<void>;
  /** Central hub only: record a donation, or move stock to another hub. */
  moveStock?(actor: Actor, input: { quantity: number; toHubId?: string }, meta: CommandMeta): Promise<void>;

  /** A hub running low asks for more blankets. */
  askForStock?(actor: Actor, quantity: number, meta: CommandMeta): Promise<unknown>;
  /** The main hub answers. Approving its own ask means the donation arrived. */
  answerAsk?(actor: Actor, ask: { id: string; hubId: string }, answer: 'approve' | 'decline'): Promise<unknown>;

  /** Demo controls. The deployed API only has the reset. */
  demo: {
    reset?(actor: Actor): Promise<void>;
    advanceClock?(minutes: number): Promise<void>;
    raceAtDeadline?(actor: Actor, offerId: string): Promise<string>;
    loadScenario?(id: 'fresh' | 'surplus' | 'detour'): Promise<void>;
  };
}

export interface BlankitAuth {
  /** Signs in one hub, shelter or driver. */
  signIn(username: string, password: string): Promise<Actor[]>;
  /** The admin code can act as anyone, so this resolves to everybody. */
  signInAdmin(code: string): Promise<Actor[]>;
  signOut(): void;
}

/** A random UUID. The backend only accepts UUIDs, so the fallback builds one too. */
export const newKey = () => {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};
