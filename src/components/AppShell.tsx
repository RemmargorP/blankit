import { clsx } from 'clsx';
import { AnimatePresence, motion } from 'motion/react';
import { CheckCircle2, ChevronDown, CircleAlert, FlaskConical, Info, RotateCcw, Swords, Timer, X } from 'lucide-react';
import { Popover, Select } from 'radix-ui';
import { useEffect, type ReactNode } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router';
import { api, type Role } from '../api';
import { SCENARIOS } from '../mock/scenarios';
import { clock } from '../lib/format';
import { useSession } from '../state/session';

const ROLE_HOME: Record<Role, string> = { shelter: '/shelter', volunteer: '/volunteer', hub: '/board' };
const ROLE_LABEL: Record<Role, string> = { shelter: 'Shelter', volunteer: 'Volunteer', hub: 'Hub' };

const NAV: Record<Role, { to: string; label: string }[]> = {
  hub: [
    { to: '/board', label: 'Dispatch board' },
    { to: '/hub', label: 'Stock desk' },
    { to: '/activity', label: 'Activity' },
  ],
  shelter: [
    { to: '/shelter', label: 'Our requests' },
    { to: '/activity', label: 'Activity' },
  ],
  volunteer: [
    { to: '/volunteer', label: 'My shift' },
    { to: '/activity', label: 'Activity' },
  ],
};

export function AppShell({ children }: { children: ReactNode }) {
  const { actor, actors, setActor, switchRole, offline, board } = useSession();
  const nav = useNavigate();
  const loc = useLocation();

  useEffect(() => {
    if (!actor) return;
    const allowed = NAV[actor.role].some((n) => loc.pathname.startsWith(n.to));
    if (!allowed) nav(ROLE_HOME[actor.role], { replace: true });
  }, [actor, loc.pathname, nav]);

  const role = actor?.role;
  const sameRole = actors.filter((a) => a.role === role);

  return (
    <div className="min-h-dvh">
      <header className="quilt-band relative text-white">
        <div className="mx-auto flex max-w-[1480px] flex-wrap items-center gap-x-5 gap-y-3 px-4 pt-4 pb-5 sm:px-7">
          <a href="/" className="flex items-baseline gap-2" aria-label="Blankit home">
            <span className="font-display text-[30px] leading-none font-extrabold tracking-[-0.03em]">Blankit</span>
          </a>

          <div role="tablist" aria-label="View as" className="flex rounded-[14px] bg-white/16 p-1 ring-1 ring-white/25">
            {(Object.keys(ROLE_HOME) as Role[]).map((r) => (
              <button
                key={r}
                role="tab"
                aria-selected={role === r}
                onClick={() => {
                  switchRole(r);
                  nav(ROLE_HOME[r]);
                }}
                className={clsx('h-9 rounded-[10px] px-3.5 text-[14px] font-semibold transition-colors sm:px-4', role === r ? 'bg-white text-frost-800 shadow-sm' : 'text-white/90 hover:bg-white/12')}
              >
                {ROLE_LABEL[r]}
              </button>
            ))}
          </div>

          {actor && sameRole.length > 1 && (
            <Select.Root value={actor.id} onValueChange={setActor}>
              <Select.Trigger aria-label={`Signed in as`} className="inline-flex h-10 items-center gap-2 rounded-xl bg-white/16 px-3.5 text-[14px] font-semibold ring-1 ring-white/25 hover:bg-white/22">
                <span className="text-white/75">as</span>
                <Select.Value />
                <ChevronDown className="size-4 opacity-80" />
              </Select.Trigger>
              <Select.Portal>
                <Select.Content position="popper" sideOffset={6} className="z-50 min-w-[220px] overflow-hidden rounded-2xl bg-white p-1.5 text-ink shadow-[var(--shadow-lift)]">
                  <Select.Viewport>
                    {sameRole.map((a) => {
                      const v = a.volunteerId ? board?.volunteers.find((x) => x.id === a.volunteerId) : undefined;
                      return (
                        <Select.Item key={a.id} value={a.id} className="flex cursor-pointer items-center justify-between gap-4 rounded-xl px-3 py-2.5 text-[15px] outline-none data-[highlighted]:bg-frost-100">
                          <Select.ItemText>{a.name}</Select.ItemText>
                          {v && <span className="text-[12.5px] text-muted">cap {v.capacity}</span>}
                        </Select.Item>
                      );
                    })}
                  </Select.Viewport>
                </Select.Content>
              </Select.Portal>
            </Select.Root>
          )}
          {actor && sameRole.length === 1 && <span className="text-[14px] font-semibold text-white/85">as {actor.name}</span>}

          <div className="ml-auto flex items-center gap-2.5">
            <span className="rounded-full bg-frost-900/70 px-3 py-1.5 text-[12.5px] font-semibold ring-1 ring-white/20">
              <span className="md:hidden">Simulated</span>
              <span className="hidden md:inline">{api.mode === 'mock' ? 'Mock server' : 'AWS API'} · simulated map &amp; times</span>
            </span>
            {board && <span className="num rounded-full bg-frost-900/70 px-3 py-1.5 text-[13px] font-bold ring-1 ring-white/20" title="Server clock">{clock(board.serverTime)}</span>}
            <DemoMenu />
          </div>
        </div>

        <nav aria-label="Sections" className="mx-auto flex max-w-[1480px] gap-1 overflow-x-auto px-4 sm:px-7">
          {(role ? NAV[role] : []).map((n) => (
            <NavLink
              key={n.to}
              to={n.to}
              className={({ isActive }) => clsx('relative whitespace-nowrap rounded-t-xl px-4 pt-2.5 pb-3 text-[15px] font-semibold transition-colors', isActive ? 'bg-snow text-frost-800' : 'text-white/85 hover:text-white')}
            >
              {n.label}
            </NavLink>
          ))}
        </nav>
        {/* Running-stitch hem along the band. */}
        <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-[46px] h-[2px] opacity-40" style={{ backgroundImage: 'linear-gradient(90deg, #fff 0 55%, transparent 55% 100%)', backgroundSize: '16px 2px' }} />
      </header>

      {offline && (
        <div role="alert" className="bg-berry-100 px-7 py-2.5 text-center text-[14px] font-semibold text-berry-700">
          Can’t reach the server: {offline}. Showing the last known state; nothing you tap will count until it reconnects.
        </div>
      )}

      <main className="mx-auto max-w-[1480px] px-4 py-6 sm:px-7">{children}</main>
      <Notices />
    </div>
  );
}

function DemoMenu() {
  const { actor, actors, board, run, refresh, notify } = useSession();
  const pending = board?.offers.filter((o) => o.status === 'PENDING') ?? [];
  const hubActor = actors.find((a) => a.role === 'hub');
  return (
    <Popover.Root>
      <Popover.Trigger className="inline-flex h-10 items-center gap-2 rounded-xl bg-white px-3.5 text-[14px] font-bold text-frost-800 shadow-sm hover:bg-frost-50">
        <FlaskConical className="size-4" aria-hidden />
        Demo
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={8} className="z-50 w-[340px] rounded-2xl bg-white p-4 text-ink shadow-[var(--shadow-lift)]">
          <p className="font-display text-lg font-bold">Demo controls</p>
          <p className="mt-1 text-[13.5px] text-muted">For judges and rehearsal. These act on the mock server only; the real API never trusts time from a browser.</p>

          {api.demo.advanceClock && (
            <div className="mt-4">
              <p className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-muted">
                <Timer className="size-4" aria-hidden /> Move the server clock
              </p>
              <div className="flex gap-2">
                {[1, 3, 15].map((m) => (
                  <button key={m} className="h-9 flex-1 rounded-lg bg-frost-100 text-[14px] font-semibold text-frost-800 hover:bg-frost-200" onClick={() => run('clock', async () => api.demo.advanceClock!(m), { success: `Server clock +${m} min` })}>
                    +{m} min
                  </button>
                ))}
              </div>
            </div>
          )}

          {api.demo.raceAtDeadline && (
            <div className="mt-4">
              <p className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-muted">
                <Swords className="size-4" aria-hidden /> Race: accept exactly at the deadline
              </p>
              {pending.length === 0 && <p className="text-[13.5px] text-muted">No offers are pending for {actor?.name}. Switch to Hub to see all.</p>}
              <div className="flex flex-col gap-1.5">
                {pending.map((o) => {
                  const v = board?.volunteers.find((x) => x.id === o.volunteerId);
                  const vActor = actors.find((a) => a.volunteerId === o.volunteerId);
                  return (
                    <button
                      key={o.id}
                      className="flex items-center justify-between rounded-lg bg-marigold-50 px-3 py-2 text-left text-[14px] font-semibold ring-1 ring-marigold-300 hover:bg-marigold-100"
                      onClick={async () => {
                        if (!vActor) return;
                        const msg = await api.demo.raceAtDeadline!(vActor, o.id);
                        notify({ tone: msg.startsWith('Expiry') ? 'conflict' : 'ok', title: 'One offer, one outcome', body: msg });
                        refresh();
                      }}
                    >
                      <span>
                        {v?.name} · {o.kind === 'job' ? 'job' : 'detour'} · {o.quantity}
                      </span>
                      <span className="text-[12.5px] text-marigold-700">fire</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {api.demo.loadScenario && (
            <div className="mt-4">
              <p className="mb-2 text-sm font-semibold text-muted">Jump to a moment</p>
              <div className="flex flex-col gap-1.5">
                {SCENARIOS.map((s) => (
                  <button key={s.id} className="rounded-lg bg-frost-50 px-3 py-2 text-left ring-1 ring-frost-200 hover:bg-frost-100" onClick={() => run('scenario', async () => api.demo.loadScenario!(s.id), { success: `Loaded: ${s.label}` })}>
                    <span className="block text-[14px] font-semibold">{s.label}</span>
                    <span className="block text-[12.5px] text-muted">{s.hint}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="mt-4 border-t-2 border-dashed border-frost-100 pt-3">
            <button
              className="inline-flex items-center gap-2 text-[14px] font-semibold text-berry-700 hover:underline"
              onClick={() => hubActor && run('reset', async () => api.demo.reset(hubActor), { success: 'Demo reset: 300 blankets at hub' })}
            >
              <RotateCcw className="size-4" aria-hidden /> Reset demo data
            </button>
          </div>
          <Popover.Arrow className="fill-white" />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function Notices() {
  const { notices, dismiss } = useSession();
  const icon = { ok: CheckCircle2, conflict: CircleAlert, error: CircleAlert, info: Info };
  return (
    <div aria-live="polite" className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-[min(380px,calc(100vw-2rem))] flex-col gap-2">
      <AnimatePresence initial={false}>
        {notices.map((n) => {
          const I = icon[n.tone];
          return (
            <motion.div
              key={n.id}
              layout
              initial={{ opacity: 0, y: 16, filter: 'blur(4px)' }}
              animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
              exit={{ opacity: 0, x: 24 }}
              transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
              className={clsx(
                'pointer-events-auto flex gap-3 rounded-2xl bg-white p-3.5 shadow-[var(--shadow-lift)] ring-2',
                n.tone === 'ok' && 'ring-pine-500/30',
                n.tone === 'conflict' && 'ring-marigold-300',
                n.tone === 'error' && 'ring-berry-500/40',
                n.tone === 'info' && 'ring-frost-200',
              )}
            >
              <I className={clsx('mt-0.5 size-5 shrink-0', n.tone === 'ok' ? 'text-pine-500' : n.tone === 'conflict' ? 'text-marigold-700' : n.tone === 'error' ? 'text-berry-500' : 'text-frost-500')} aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="font-semibold leading-snug">{n.title}</p>
                {n.body && <p className="mt-0.5 text-[14px] leading-snug text-muted">{n.body}</p>}
              </div>
              <button onClick={() => dismiss(n.id)} className="grid size-7 place-items-center rounded-lg text-muted hover:bg-frost-50" aria-label="Dismiss">
                <X className="size-4" />
              </button>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
