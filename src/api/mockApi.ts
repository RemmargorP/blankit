import { Engine } from '../mock/engine';
import { runScenario } from '../mock/scenarios';
import type { BlankitApi } from './client';
import type { Actor } from './types';

const KEY = 'blankit.mock-server.v2';
const LATENCY = 120;

/**
 * Browser-side stand-in for the AWS backend. State persists to localStorage so
 * two tabs (say, a shelter and a volunteer) act as two clients of one server.
 */
export function createMockApi(): BlankitApi {
  const engine = new Engine();
  const saved = localStorage.getItem(KEY);
  if (saved) {
    try {
      engine.importState(saved);
    } catch {
      localStorage.removeItem(KEY);
    }
  }
  const load = () => {
    const s = localStorage.getItem(KEY);
    if (s) engine.importState(s);
  };
  const save = () => localStorage.setItem(KEY, engine.exportState());
  const wait = () => new Promise((r) => setTimeout(r, LATENCY));

  async function call<T>(fn: () => T, write = true): Promise<T> {
    await wait();
    load();
    try {
      const v = fn();
      if (write) save();
      return v;
    } catch (e) {
      save(); // rejected commands still write their receipt and audit entry
      throw e;
    }
  }

  return {
    mode: 'mock',
    listActors: async () => engine.actors(),
    getBoard: (a: Actor) => call(() => engine.board(a)),
    getNearby: (a) => call(() => ({ surplus: engine.surplusFor(a), urgent: [] })),
    submitRequest: (a, i, m) => call(() => engine.submitRequest(a, i, m)),
    reconfirm: (a, id, m) => call(() => engine.reconfirm(a, id, m)),
    cancelRequest: (a, id, m) => call(() => engine.cancelRequest(a, id, m)),
    claimSurplus: (a, i, m) => call(() => engine.claimSurplus(a, i, m)),
    respond: (a, id, ans, m) => call(() => engine.respond(a, id, ans, m)),
    setShift: (a, on, m) => call(() => engine.setShift(a, on, m)),
    advance: (a, id, m) => call(() => engine.advance(a, id, m)),
    confirmDropoff: (a, i, m) => call(() => engine.confirmDropoff(a, i, m)),
    checkout: (a, i, m) => call(() => engine.checkout(a, i, m)),
    checkin: (a, i, m) => call(() => engine.checkin(a, i, m)),
    confirmBulkContact: (a, id, m) => call(() => engine.confirmBulkContact(a, id, m)),
    demo: {
      reset: () => call(() => engine.reset()),
      loadScenario: (id) => call(() => runScenario(engine, id)),
      advanceClock: (minutes) => call(() => engine.advanceClock(minutes * 60_000)),
      raceAtDeadline: (a, offerId) =>
        call(() => {
          const r = engine.raceAtDeadline(offerId, a);
          return r.winner === 'accepted' ? 'Accept won (sent before the deadline).' : `Expiry won. Late accept was rejected: “${r.acceptError}”`;
        }),
    },
  };
}
