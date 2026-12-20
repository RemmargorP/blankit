import { actorFrom, jobOfferId, nameOf, offerPath, stopOfferId, toAudit, toBoard, toSurplus, type RawBoard, type RawEvent, type RawRequest, type RawSurplus } from './awsAdapter';
import type { BlankitApi } from './client';
import { newKey } from './client';
import { ApiError, type Actor, type Role, type UrgentCall } from './types';

/**
 * Client for the AWS backend in backend/ (API Gateway → Lambda → DynamoDB).
 *
 * Each person signs in with their own demo code, typed in or loaded from the
 * private codes file while the app is running. Codes live in this tab's
 * sessionStorage only: never in the build, the URL or localStorage. The Android
 * app keeps them in its own private storage, so a phone stays signed in. The backend
 * works out who is calling from the code. Only the admin code may name somebody
 * to act as (X-Act-As); the backend ignores that header from everyone else.
 */

interface Login {
  role: Role;
  id: string;
  name: string;
  main?: boolean;
  /** This code is the admin's, so every call says who it is for. */
  admin?: boolean;
  code: string;
}

type Key = Pick<Login, 'code'> & Partial<Login>;

const STORE = 'blankit.logins.v2';
/** android/ adds this word to the browser name. */
const store = navigator.userAgent.includes('BlankitApp') ? localStorage : sessionStorage;
const ROLES: Role[] = ['hub', 'shelter', 'volunteer'];
const CODE = /^[A-Za-z0-9_-]{24,256}$/;

/** Second UUID for the same tap, so a retry sends the same pair. */
const siblingKey = (key: string) => key.slice(0, -1) + ((parseInt(key.slice(-1), 16) ^ 1) & 15).toString(16);

export function createAwsApi(base: string): BlankitApi {
  const root = base.replace(/\/+$/, '');
  const local = /^https?:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(root);
  const expiries = new Map<string, number>();

  let logins: Login[] = (() => {
    try {
      const saved = JSON.parse(store.getItem(STORE) ?? 'null') as { root: string; logins: Login[] } | null;
      return saved?.root === root ? saved.logins : [];
    } catch {
      return [];
    }
  })();
  const keep = (next: Login[]) => {
    logins = next;
    store.setItem(STORE, JSON.stringify({ root, logins }));
  };
  const people = () => logins.map((l) => actorFrom(l.role, l.id, l.name, l.main, l.admin));

  async function send<T>(who: Key | undefined, method: string, path: string, body?: unknown, tries = 3): Promise<T> {
    const res = await fetch(root + path, {
      method,
      headers: { ...(who ? { Authorization: `Bearer ${who.code}` } : {}), ...(who?.admin ? { 'X-Act-As': `${who.role}/${who.id}` } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    if (res.ok) return json as T;
    const message = (json as { message?: string } | undefined)?.message;
    // The backend handles one change at a time. This answer means it did nothing yet, so ask again.
    if (res.status === 409 && message?.startsWith('Demo is busy') && tries > 1) {
      await new Promise((r) => setTimeout(r, 300));
      return send<T>(who, method, path, body, tries - 1);
    }
    // A 5xx may or may not have been applied. Treat it like a lost connection so a retry reuses the same key.
    if (res.status >= 500) throw new Error(`The server had a problem (${res.status}).`);
    throw new ApiError({ status: res.status, code: `HTTP_${res.status}`, message: message ?? `Request failed (${res.status}).`, current: json });
  }

  const call = <T>(actor: Actor, method: string, path: string, body?: unknown) => send<T>(logins.find((l) => l.id === actor.id), method, path, body);

  const loadBoard = async (actor: Actor) => {
    const board = toBoard(await call<RawBoard>(actor, 'GET', '/board'), actor);
    for (const o of board.offers) expiries.set(o.id, o.expiresAt);
    return board;
  };

  /** A request the hub already approved goes straight back to the search after an edit. New ones wait for the hub. */
  async function resume(actor: Actor, r: RawRequest) {
    if (r.status !== 'pending_dispatch' || !r.autoDispatch) return;
    await call(actor, 'POST', `/requests/${r.requestId}/auto-dispatch`).catch(() => undefined);
  }

  async function signIn(input: string): Promise<Actor[]> {
    const text = input.trim();
    let found: { code: string; role?: Role; id?: string }[];
    if (text.startsWith('{')) {
      let file: Partial<Record<Role, Record<string, string>>> & { admin?: string };
      try {
        file = JSON.parse(text);
      } catch {
        throw new Error('That file isn’t valid JSON.');
      }
      found = file.admin ? [{ code: file.admin }] : ROLES.flatMap((role) => Object.entries(file[role] ?? {}).map(([id, code]) => ({ role, id, code })));
      if (found.length === 0) throw new Error('No login codes found in that file.');
    } else {
      found = [{ code: text.replace(/^Bearer\s+/i, '') }];
    }
    if (found.some((f) => typeof f.code !== 'string' || !CODE.test(f.code))) throw new Error(found.length > 1 ? 'Some codes in that file are not in the expected format.' : 'That doesn’t look like a login code. Copy the whole code, without quotes.');

    let raw: RawBoard;
    try {
      raw = await send<RawBoard>(found[0], 'GET', '/board');
    } catch (e) {
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) throw new Error('The server didn’t accept that code. Codes only work with the demo data they were made for.');
      if (e instanceof ApiError) throw e;
      throw new Error('Can’t reach the server. Check your connection and try again.');
    }
    const admin = raw.actor.admin === true;
    // The admin code is everybody at once.
    if (admin) {
      const { code } = found[0];
      found = [
        ...raw.hubs.map((h) => ({ role: 'hub' as Role, id: h.hubId, code })),
        ...raw.shelters.map((s) => ({ role: 'shelter' as Role, id: s.shelterId, code })),
        ...raw.volunteers.map((v) => ({ role: 'volunteer' as Role, id: v.volunteerId, code })),
      ];
    }
    const fresh = found.map<Login>((f) => {
      const role = f.role ?? raw.actor.role;
      const id = f.id ?? raw.actor.entityId;
      return { role, id, code: f.code, name: nameOf(raw, role, id), main: role === 'hub' && raw.hubs.some((h) => h.hubId === id && h.hubType === 'central'), ...(admin ? { admin } : {}) };
    });
    const order = (l: Login) => `${ROLES.indexOf(l.role)}${l.id}`;
    // A whole file replaces everyone: logins from an older demo would only be refused.
    const others = admin || text.startsWith('{') ? [] : logins.filter((l) => !fresh.some((f) => f.id === l.id));
    keep([...others, ...fresh].sort((a, b) => order(a).localeCompare(order(b))));
    return fresh.map((l) => actorFrom(l.role, l.id, l.name, l.main, l.admin));
  }

  return {
    mode: 'aws',
    auth: {
      signIn,
      signOut: () => {
        logins = [];
        store.removeItem(STORE);
      },
    },
    listActors: async () => people(),
    getBoard: loadBoard,
    // The admin reads the whole log. Other logins only see their own part, so join what everyone signed in here can see.
    getActivity: async (board) => {
      const admin = logins.find((l) => l.admin);
      const logs = await Promise.all((admin ? [admin] : logins).map((l) => send<{ activity: RawEvent[] }>(l, 'GET', '/activity').then((r) => r.activity, () => [])));
      return toAudit([...new Map(logs.flat().map((e) => [e.eventId, e])).values()], board);
    },
    getNearby: async (a) => {
      const r = await call<{ surplus: RawSurplus[]; urgent?: UrgentCall[] }>(a, 'GET', '/surplus');
      return { surplus: toSurplus(r.surplus, a), urgent: r.urgent ?? [] };
    },

    submitRequest: async (a, { requestId, draft }, meta) => {
      const deadline = new Date(draft.window.end).toISOString();
      const fields = {
        blanketsNeeded: draft.target,
        blanketsOnHand: draft.onHand,
        incomingDeliveries: draft.externalInbound > 0 ? [{ quantity: draft.externalInbound, expectedAt: deadline }] : [],
        neededBy: deadline,
        receivingStartsAt: new Date(draft.window.start).toISOString(),
        receivingEndsAt: deadline,
      };
      if (!requestId) {
        return call<RawRequest>(a, 'POST', '/requests', { requestId: meta.idempotencyKey, shelterId: a.shelterId, ...fields });
      }
      let saved = await call<RawRequest>(a, 'PATCH', `/requests/${requestId}`, { ...fields, expectedVersion: meta.expectedVersion, ...(draft.bulkCutConfirmed ? { confirmBulkReduction: true } : {}), ...(draft.urgent === undefined ? {} : { urgent: draft.urgent }) });
      // An edit with no changes is ignored by the backend, so refresh the confirmation explicitly.
      if (saved.version === meta.expectedVersion) saved = await call<RawRequest>(a, 'POST', `/requests/${requestId}/confirm`, { expectedVersion: saved.version });
      await resume(a, saved);
      return saved;
    },
    reconfirm: (a, id, meta) => call(a, 'POST', `/requests/${id}/confirm`, { expectedVersion: meta.expectedVersion }),
    confirmBulkContact: (a, id, meta) => call(a, 'POST', `/requests/${id}/confirm`, { expectedVersion: meta.expectedVersion, phoneConfirmed: true }),
    cancelRequest: (a, id, meta) => call(a, 'PATCH', `/requests/${id}`, { blanketsNeeded: 0, expectedVersion: meta.expectedVersion, confirmBulkReduction: true }),
    startDispatch: async (a, id) => {
      await call(a, 'POST', `/requests/${id}/auto-dispatch`);
    },
    claimSurplus: (a, i, meta) => call(a, 'POST', `/surplus/${i.lotId}/claim`, { requestId: meta.idempotencyKey, offerId: siblingKey(meta.idempotencyKey), quantity: i.quantity, requeueOnFailure: i.fallbackOptIn }),

    respond: (a, id, answer) => call(a, 'POST', offerPath(id, answer)),
    setShift: (a, onShift) => call(a, 'PATCH', '/volunteers/me/shift', { onShift }),
    promiseHelp: (a, i, meta) => call(a, 'POST', `/urgent/${i.tripId}/help`, { helpId: meta.idempotencyKey, quantity: i.quantity }),
    collectHelp: (a, i, meta) => call(a, 'POST', `/trips/${i.tripId}/collect`, { operationId: meta.idempotencyKey, helpId: i.helpId, quantity: i.quantity }),
    advance: (a, tripId) => call(a, 'POST', `/trips/${tripId}/advance`, {}),
    askForStock: (a, quantity, meta) => call(a, 'POST', '/stock-asks', { askId: meta.idempotencyKey, quantity }),
    answerAsk: (a, ask, answer) => call(a, 'POST', `/stock-asks/${ask.id}/${answer}`, { hubId: ask.hubId }),
    endRest: (a) => call(a, 'POST', '/volunteers/me/end-rest'),
    confirmDropoff: (a, i, meta) => {
      const offerId = stopOfferId(i.stopId);
      return call(a, 'POST', `/trips/${i.tripId}/dropoffs`, { operationId: meta.idempotencyKey, quantity: i.accepted, ...(offerId ? { offerId } : {}) });
    },
    checkout: (a, i, meta) => call(a, 'POST', `/trips/${i.tripId}/pickup`, { operationId: meta.idempotencyKey, quantity: i.quantity }),
    checkin: (a, i, meta) => call(a, 'POST', `/trips/${i.tripId}/hub-check-in`, { operationId: meta.idempotencyKey, quantity: i.quantity }),
    moveStock: async (a, i, meta) => {
      await call(a, 'POST', '/central/stock', { operationId: meta.idempotencyKey, quantity: i.quantity, action: i.toHubId ? 'transfer' : 'receive', ...(i.toHubId ? { destinationHubId: i.toHubId } : {}) });
    },

    // The deployed API has a reset but no clock. scripts/local_backend.py adds one for rehearsal on this computer.
    demo: local
      ? {
          reset: () => send(undefined, 'POST', '/__local/reset', {}),
          advanceClock: (minutes) => send(undefined, 'POST', '/__local/clock', { seconds: minutes * 60 }),
          raceAtDeadline: async (a, offerId) => {
            await send(undefined, 'POST', '/__local/clock', { toEpoch: expiries.get(offerId)! / 1000, sweep: false });
            try {
              await call(a, 'POST', offerPath(offerId, 'accept'));
              return 'Accept won (sent before the deadline).';
            } catch (e) {
              return `Expiry won. Late accept was rejected: “${e instanceof Error ? e.message : e}”`;
            }
          },
          loadScenario: async (id) => {
            await send(undefined, 'POST', '/__local/reset', {});
            if (id === 'fresh') return;
            const as = (who: string) => {
              const a = people().find((p) => p.id === who);
              if (!a) throw new ApiError({ status: 403, code: 'LOGIN', message: `This needs the login code for ${who}. Load the whole codes file first.` });
              return a;
            };
            const now = Date.now();
            const a = as('shelter-a');
            const window = { start: now, end: now + 3 * 3600_000 };
            const r = await call<RawRequest>(a, 'POST', '/requests', { requestId: newKey(), shelterId: a.shelterId, blanketsNeeded: 30, blanketsOnHand: 0, incomingDeliveries: [], neededBy: new Date(window.end).toISOString(), receivingStartsAt: new Date(now).toISOString(), receivingEndsAt: new Date(window.end).toISOString() });
            const { trip } = await call<{ trip: { tripId: string; volunteerId: string; hubId: string } }>(a, 'POST', `/requests/${r.requestId}/auto-dispatch`);
            await call(as(trip.volunteerId), 'POST', offerPath(jobOfferId(trip.tripId), 'accept'));
            await call(as(trip.hubId), 'POST', `/trips/${trip.tripId}/pickup`, { operationId: newKey(), quantity: 30 });
            const cur = await call<RawRequest>(a, 'GET', `/requests/${r.requestId}`);
            await call(a, 'PATCH', `/requests/${r.requestId}`, { blanketsNeeded: 5, expectedVersion: cur.version });
            if (id === 'surplus') return;
            await call(as('shelter-b'), 'POST', `/surplus/${trip.tripId}/claim`, { requestId: newKey(), offerId: newKey(), quantity: 15, requeueOnFailure: true });
          },
        }
      : {
          // The backend allows this for the admin and the main hub only.
          reset: (a) => call(a, 'POST', '/demo/reset', { confirm: true }),
        },
  };
}
