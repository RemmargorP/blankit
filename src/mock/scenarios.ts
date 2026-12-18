import type { Actor, JobOffer } from '../api/types';
import type { Engine } from './engine';
import { ACTORS } from './seed';

/**
 * Rehearsal scenarios for the demo video. Each one resets the mock server and
 * replays real commands, so every rule and audit entry is produced as normal.
 */
export type ScenarioId = 'fresh' | 'surplus' | 'detour';

export const SCENARIOS: { id: ScenarioId; label: string; hint: string }[] = [
  { id: 'fresh', label: 'Fresh start', hint: '300 blankets at hub, no requests' },
  { id: 'surplus', label: '30 → 5 after pickup', hint: 'Asha is mid-route with 25 spare; Shelter B sees the popup' },
  { id: 'detour', label: 'Detour waiting on Asha', hint: 'Shelter B asked for 15 with fallback on; Asha has 3 minutes' },
];

const a = (id: string): Actor => ACTORS.find((x) => x.id === id)!;
let n = 0;
const k = () => ({ idempotencyKey: `scn-${Date.now()}-${n++}` });

export function runScenario(e: Engine, id: ScenarioId) {
  e.reset();
  if (id === 'fresh') return;
  const now = e.now();
  const window = { start: now, end: now + 3 * 3600_000 };
  const shA = a('act-sh-a');
  const asha = a('act-v-asha');
  const hub = a('act-hub');
  const r = e.submitRequest(shA, { draft: { target: 30, onHand: 0, externalInbound: 0, window }, confirm: true }, k());
  const offer = e.board(hub).offers.find((o): o is JobOffer => o.kind === 'job' && o.status === 'PENDING')!;
  e.respond(asha, offer.id, 'accept', k());
  const trip = e.board(asha).trips[0];
  e.advance(asha, trip.id, k());
  e.advance(asha, trip.id, k());
  e.checkout(hub, { tripId: trip.id, quantity: 30, expectedRouteRevision: trip.routeRevision }, k());
  e.advance(asha, trip.id, k());
  const cur = e.board(shA).requests.find((x) => x.id === r.id)!;
  e.submitRequest(shA, { requestId: r.id, draft: { target: 5, onHand: 0, externalInbound: 0, window }, confirm: true }, { ...k(), expectedVersion: cur.version });
  if (id === 'surplus') return;
  const shB = a('act-sh-b');
  const opp = e.surplusFor(shB)[0];
  e.claimSurplus(shB, { lotId: opp.lotId, quantity: 15, fallbackOptIn: true }, k());
}
