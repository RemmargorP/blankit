import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, ApiError, newKey, type Actor, type Board, type Role, type SurplusOpportunity, type UrgentCall } from '../api';

// Every board read scans the DynamoDB table, so poll AWS gently.
const POLL_MS = api.mode === 'aws' ? 3000 : 1500;
const ACTOR_KEY = 'blankit.actor';

export interface Notice {
  id: string;
  tone: 'ok' | 'conflict' | 'error' | 'info';
  title: string;
  body?: string;
}

interface Session {
  actors: Actor[];
  actor: Actor | null;
  setActor: (id: string) => void;
  switchRole: (role: Role) => void;
  /** True while the sign-in screen should be shown (AWS backend only). */
  loginOpen: boolean;
  /** Everyone but the admin sees only their own page. The mock has no sign-in, so it is open. */
  canSwitch: boolean;
  signIn: (username: string, password: string) => Promise<void>;
  signInAdmin: (code: string) => Promise<void>;
  signOut: () => void;
  board: Board | null;
  surplus: SurplusOpportunity[];
  urgent: UrgentCall[];
  loading: boolean;
  offline: string | null;
  refresh: () => Promise<void>;
  /** Server time estimate for display only (countdowns). The server decides expiry. */
  serverNow: () => number;
  /**
   * Run a mutation. One idempotency key per user intent: pass the same `intent`
   * string on retries of the same tap and the server returns the original result.
   */
  run: <T>(label: string, fn: (actor: Actor, key: string) => Promise<T>, opts?: { success?: string; intent?: string }) => Promise<T | undefined>;
  pending: string | null;
  notices: Notice[];
  dismiss: (id: string) => void;
  notify: (n: Omit<Notice, 'id'>) => void;
  selection: { volunteerId?: string; requestId?: string };
  select: (s: { volunteerId?: string; requestId?: string }) => void;
}

const Ctx = createContext<Session | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [actors, setActors] = useState<Actor[]>([]);
  const [actorId, setActorId] = useState<string | null>(() => localStorage.getItem(ACTOR_KEY));
  const [board, setBoard] = useState<Board | null>(null);
  const [surplus, setSurplus] = useState<SurplusOpportunity[]>([]);
  const [urgent, setUrgent] = useState<UrgentCall[]>([]);
  const [loading, setLoading] = useState(true);
  const [ready, setReady] = useState(false);
  const [offline, setOffline] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [selection, select] = useState<Session['selection']>({});
  const offset = useRef(0);
  const intents = useRef(new Map<string, string>());

  useEffect(() => {
    api
      .listActors()
      .then(setActors)
      .catch((e) => setOffline(String(e.message ?? e)))
      .finally(() => setReady(true));
  }, []);

  const actor = useMemo(() => actors.find((a) => a.id === actorId) ?? actors.find((a) => a.role === 'hub') ?? actors[0] ?? null, [actors, actorId]);
  // Replies for someone you have since switched away from are dropped.
  const current = useRef(actor);
  current.current = actor;

  const notify = useCallback((n: Omit<Notice, 'id'>) => {
    const id = newKey();
    setNotices((xs) => [...xs.slice(-3), { ...n, id }]);
    window.setTimeout(() => setNotices((xs) => xs.filter((x) => x.id !== id)), n.tone === 'conflict' || n.tone === 'error' ? 9000 : 5000);
  }, []);

  const refresh = useCallback(async () => {
    if (!actor) return;
    try {
      const [b, s] = await Promise.all([api.getBoard(actor), actor.role === 'shelter' ? api.getNearby(actor) : Promise.resolve({ surplus: [], urgent: [] })]);
      if (current.current?.id !== actor.id) return;
      offset.current = b.serverTime - Date.now();
      setBoard(b);
      setSurplus(s.surplus);
      setUrgent(s.urgent);
      setOffline(null);
    } catch (e) {
      if (current.current?.id !== actor.id) return;
      const refused = e instanceof ApiError && (e.status === 401 || e.status === 403);
      setOffline(refused ? 'your sign-in has ended. Sign out and sign in again' : e instanceof ApiError ? e.message : 'no connection');
    } finally {
      setLoading(false);
    }
  }, [actor]);

  useEffect(() => {
    setLoading(true);
    setBoard(null);
    setSurplus([]);
    setUrgent([]);
  }, [actor]);

  useEffect(() => {
    if (!actor) return;
    let busy = false;
    const poll = async () => {
      if (busy || (api.mode === 'aws' && document.hidden)) return;
      busy = true;
      await refresh();
      busy = false;
    };
    poll();
    const t = window.setInterval(poll, POLL_MS);
    document.addEventListener('visibilitychange', poll);
    const onStorage = (e: StorageEvent) => e.key?.startsWith('blankit.mock') && refresh();
    window.addEventListener('storage', onStorage);
    return () => {
      window.clearInterval(t);
      window.removeEventListener('storage', onStorage);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [actor, refresh]);

  const setActor = useCallback((id: string) => {
    localStorage.setItem(ACTOR_KEY, id);
    setActorId(id);
    select({});
  }, []);

  const switchRole = useCallback(
    (role: Role) => {
      if (actor?.role === role) return;
      const remembered = localStorage.getItem(`${ACTOR_KEY}.${role}`);
      const next = actors.find((a) => a.id === remembered) ?? actors.find((a) => a.role === role);
      if (next) setActor(next.id);
    },
    [actor, actors, setActor],
  );

  useEffect(() => {
    if (actor) localStorage.setItem(`${ACTOR_KEY}.${actor.role}`, actor.id);
  }, [actor]);

  const run = useCallback<Session['run']>(
    async (label, fn, opts) => {
      if (!actor) return undefined;
      const intent = opts?.intent ?? `${label}:${newKey()}`;
      let key = intents.current.get(intent);
      if (!key) {
        key = newKey();
        intents.current.set(intent, key);
      }
      setPending(label);
      try {
        const v = await fn(actor, key);
        intents.current.delete(intent);
        if (opts?.success) notify({ tone: 'ok', title: opts.success });
        await refresh();
        return v;
      } catch (e) {
        if (e instanceof ApiError) {
          intents.current.delete(intent);
          notify({ tone: e.status === 409 ? 'conflict' : 'error', title: e.status === 409 && (api.mode === 'mock' || /changed|already|expired|no longer|refresh/i.test(e.message)) ? 'Someone got there first' : 'That did not go through', body: e.message });
          await refresh();
        } else {
          // Network failure: keep the key so a retry of this intent is deduplicated server-side.
          notify({ tone: 'error', title: 'No connection', body: 'Your tap was not confirmed. Try again; it will not be counted twice.' });
        }
        return undefined;
      } finally {
        setPending(null);
      }
    },
    [actor, notify, refresh],
  );

  const signIn = useCallback(
    async (username: string, password: string) => {
      const [me] = await api.auth!.signIn(username, password);
      setActors([me]);
      setActor(me.id);
      setOffline(null);
    },
    [setActor],
  );
  const signInAdmin = useCallback(
    async (code: string) => {
      const everyone = await api.auth!.signInAdmin(code);
      setActors(everyone);
      // The admin starts at the main hub.
      setActor((everyone.find((a) => a.main) ?? everyone[0]).id);
      setOffline(null);
    },
    [setActor],
  );
  const signOut = useCallback(() => {
    api.auth?.signOut();
    setActors([]);
    setOffline(null);
  }, []);

  const serverNow = useCallback(() => Date.now() + offset.current, []);

  const value: Session = {
    actors,
    actor,
    setActor,
    switchRole,
    loginOpen: !!api.auth && ready && actors.length === 0,
    canSwitch: !api.auth || !!actor?.admin,
    signIn,
    signInAdmin,
    signOut,
    board,
    surplus,
    urgent,
    loading,
    offline,
    refresh,
    serverNow,
    run,
    pending,
    notices,
    dismiss: (id) => setNotices((xs) => xs.filter((x) => x.id !== id)),
    notify,
    selection,
    select,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession() {
  const s = useContext(Ctx);
  if (!s) throw new Error('useSession outside SessionProvider');
  return s;
}

/** Re-render on an interval for countdowns, using server-offset time. */
export function useNow(intervalMs = 250) {
  const { serverNow } = useSession();
  const [now, setNow] = useState(serverNow);
  useEffect(() => {
    const t = window.setInterval(() => setNow(serverNow()), intervalMs);
    return () => window.clearInterval(t);
  }, [serverNow, intervalMs]);
  return now;
}
