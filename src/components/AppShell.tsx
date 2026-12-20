import { clsx } from 'clsx';
import { AnimatePresence, motion } from 'motion/react';
import { CheckCircle2, ChevronDown, CircleAlert, Database, FlaskConical, Info, LogOut, RotateCcw, Swords, Timer, UserPlus, X } from 'lucide-react';
import { Popover, Select } from 'radix-ui';
import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router';
import { api, type Role } from '../api';
import { SCENARIOS } from '../mock/scenarios';
import { StatusDot } from './ui';
import { useSession } from '../state/session';

const ROLE_HOME: Record<Role, string> = { shelter: '/shelter', volunteer: '/volunteer', hub: '/hub' };
const ROLE_LABEL: Record<Role, string> = { shelter: 'Shelter', volunteer: 'Volunteer', hub: 'Hub' };

const ADMIN_NAV = [
  { to: '/admin', label: 'Overview' },
  { to: '/admin/stock', label: 'Stock' },
  { to: '/admin/log', label: 'API and data' },
];

const NAV: Record<Role, { to: string; label: string }[]> = {
  hub: [
    { to: '/hub', label: 'Hub' },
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
  const { actor, actors, setActor, switchRole, offline, board, loginOpen, closeLogin } = useSession();
  const nav = useNavigate();
  const loc = useLocation();
  const main = actors.find((a) => a.main);

  useEffect(() => {
    if (!actor || loginOpen) return;
    // The address bar is already right when a tap changes both the person and the page; `loc` may lag behind.
    const path = window.location.pathname;
    if (path.startsWith('/admin') && actor.admin && !actor.main && main) return setActor(main.id);
    const allowed = NAV[actor.role].some((n) => path.startsWith(n.to)) || (actor.main && path.startsWith('/admin'));
    if (!allowed) nav(ROLE_HOME[actor.role], { replace: true });
  }, [actor, loginOpen, loc.pathname, nav]);

  // The admin page reads the whole network, which is what the main hub sees.
  const inAdmin = !!actor?.main && loc.pathname.startsWith('/admin');
  const role = inAdmin ? undefined : actor?.role;
  const tabs = inAdmin ? ADMIN_NAV : actor ? NAV[actor.role] : [];
  const sameRole = actors.filter((a) => a.role === role);

  return (
    <div className="min-h-dvh">
      <header className="quilt-band relative text-white">
        <div className="mx-auto flex max-w-[1480px] flex-wrap items-center gap-x-5 gap-y-3 px-4 pt-4 pb-5 sm:px-7">
          <a href="/" className="flex items-baseline gap-2" aria-label="Blankit home">
            <span className="font-[family-name:var(--font-logo)] text-[30px] [font-size-adjust:none] leading-none font-extrabold tracking-[-0.03em]">Blankit</span>
          </a>

          {actor && <div role="tablist" aria-label="View as" className="flex max-sm:order-1 rounded-[14px] bg-white/16 p-1 ring-1 ring-white/25">
            {main?.admin && (
              <button
                role="tab"
                aria-selected={inAdmin}
                onClick={() => {
                  closeLogin();
                  setActor(main.id);
                  nav('/admin');
                }}
                className={clsx('h-9 rounded-[10px] px-3 text-[14px] font-semibold transition-colors sm:px-4', inAdmin ? 'bg-white text-frost-800 shadow-sm' : 'text-white/90 hover:bg-white/12')}
              >
                Admin
              </button>
            )}
            {(Object.keys(ROLE_HOME) as Role[]).map((r) => (
              <button
                key={r}
                role="tab"
                aria-selected={role === r}
                onClick={() => {
                  const known = actors.some((a) => a.role === r);
                  if (known) closeLogin();
                  switchRole(r);
                  if (known) nav(ROLE_HOME[r]);
                }}
                className={clsx('h-9 rounded-[10px] px-3 text-[14px] font-semibold transition-colors sm:px-4', role === r ? 'bg-white text-frost-800 shadow-sm' : 'text-white/90 hover:bg-white/12')}
              >
                {ROLE_LABEL[r]}
              </button>
            ))}
          </div>}

          {actor && sameRole.length > 1 && (
            <Select.Root value={actor.id} onValueChange={setActor}>
              <Select.Trigger aria-label="Signed in as" className="inline-flex max-sm:order-1 h-10 items-center gap-2 rounded-xl bg-white/16 px-3.5 text-[14px] font-semibold ring-1 ring-white/25 hover:bg-white/22">
                <Select.Value />
                <ChevronDown className="size-4 opacity-80" />
              </Select.Trigger>
              <Select.Portal>
                <Select.Content position="popper" sideOffset={6} className="z-50 max-h-[min(420px,var(--radix-select-content-available-height))] min-w-[220px] overflow-hidden rounded-2xl bg-white p-1.5 text-ink shadow-[var(--shadow-lift)]">
                  <Select.Viewport>
                    {sameRole.map((a) => {
                      const v = a.volunteerId ? board?.volunteers.find((x) => x.id === a.volunteerId) : undefined;
                      return (
                        <Select.Item key={a.id} value={a.id} className="flex cursor-pointer items-center justify-between gap-4 rounded-xl px-3 py-2.5 text-[15px] outline-none data-[highlighted]:bg-frost-100">
                          <Select.ItemText>{a.name}</Select.ItemText>
                          {v && <StatusDot online={v.onShift} />}
                        </Select.Item>
                      );
                    })}
                  </Select.Viewport>
                </Select.Content>
              </Select.Portal>
            </Select.Root>
          )}
          {actor && !inAdmin && sameRole.length === 1 && <span className="max-sm:order-1 text-[14px] font-semibold text-white/85">{actor.name}</span>}

          <div className="ml-auto flex items-center gap-2.5">
            {actor && <DemoMenu />}
          </div>
        </div>

        <nav aria-label="Sections" className="mx-auto flex max-w-[1480px] gap-1 overflow-x-auto px-4 sm:px-7">
          {(loginOpen ? [] : tabs).map((n) => (
            <NavLink
              key={n.to}
              to={n.to}
              end={n.to === '/admin'}
              className={({ isActive }) => clsx('relative whitespace-nowrap rounded-t-xl px-4 pt-2.5 pb-3 text-[15px] font-semibold transition-colors', isActive ? 'bg-snow text-frost-800' : 'text-white/85 hover:text-white')}
            >
              {n.label}
            </NavLink>
          ))}
        </nav>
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
  const { actor, actors, board, run, refresh, notify, openLogin, signOut, setActor } = useSession();
  const nav = useNavigate();
  const [asking, setAsking] = useState(false);
  const pending = board?.offers.filter((o) => o.status === 'PENDING') ?? [];
  const main = actors.find((a) => a.main);
  return (
    <Popover.Root onOpenChange={() => setAsking(false)}>
      <Popover.Trigger className="inline-flex h-10 items-center gap-2 rounded-xl bg-white px-3.5 text-[14px] font-bold text-frost-800 shadow-sm hover:bg-frost-50">
        <FlaskConical className="size-4" aria-hidden />
        Demo
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={8} className="z-50 w-[340px] rounded-2xl bg-white p-4 text-ink shadow-[var(--shadow-lift)]">
          <p className="font-display text-lg font-bold">Demo</p>

          {main && (
            <div className="mt-3 flex flex-col gap-1.5">
              <Popover.Close asChild>
                <button
                  className="inline-flex items-center gap-2 rounded-lg bg-frost-50 px-3 py-2 text-left text-[14px] font-semibold ring-1 ring-frost-200 hover:bg-frost-100"
                  onClick={() => {
                    if (actor?.id !== main.id) setActor(main.id);
                    nav('/admin');
                  }}
                >
                  <Database className="size-4" aria-hidden /> Open the admin page
                </button>
              </Popover.Close>
              {asking ? (
                <div className="rounded-lg bg-berry-50 p-3 ring-1 ring-berry-500/30">
                  <p className="text-[13.5px] text-berry-700">This clears every request and delivery, for everyone using the demo.</p>
                  <div className="mt-2 flex gap-2">
                    <Popover.Close asChild>
                      <button className="rounded-lg bg-berry-700 px-3 py-1.5 text-[13.5px] font-semibold text-white" onClick={() => run('reset', () => api.demo.reset!(main), { success: 'Demo reset to its starting state' })}>
                        Yes, reset
                      </button>
                    </Popover.Close>
                    <button className="rounded-lg px-3 py-1.5 text-[13.5px] font-semibold text-berry-700 hover:bg-berry-100" onClick={() => setAsking(false)}>
                      Keep it
                    </button>
                  </div>
                </div>
              ) : (
                <button className="inline-flex items-center gap-2 rounded-lg px-3 py-2 text-left text-[14px] font-semibold text-berry-700 hover:bg-berry-50" onClick={() => setAsking(true)}>
                  <RotateCcw className="size-4" aria-hidden /> Reset demo
                </button>
              )}
            </div>
          )}

          {api.auth && (
            <div className="mt-4 flex flex-col gap-1.5">
              <p className="text-[13.5px] text-muted">Signed in as {main?.admin ? 'admin' : actors.length === 1 ? actor?.name : `${actors.length} people`}.</p>
              <Popover.Close asChild><button className="inline-flex items-center gap-2 rounded-lg bg-frost-50 px-3 py-2 text-left text-[14px] font-semibold ring-1 ring-frost-200 hover:bg-frost-100" onClick={openLogin}>
                <UserPlus className="size-4" aria-hidden /> Add another person
              </button></Popover.Close>
              <Popover.Close asChild><button className="inline-flex items-center gap-2 rounded-lg px-3 py-2 text-left text-[14px] font-semibold text-berry-700 hover:bg-berry-50" onClick={signOut}>
                <LogOut className="size-4" aria-hidden /> Sign everyone out
              </button></Popover.Close>
            </div>
          )}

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
                    <span className="block text-[14px] font-semibold">{api.mode === 'mock' ? s.label : s.label.replace('Asha', 'the volunteer')}</span>
                    <span className="block text-[12.5px] text-muted">{api.mode === 'mock' ? s.hint : s.hint.replace('300 blankets at hub', '300 blankets across four hubs').replace('Asha is', 'A volunteer is').replace('Asha has', 'they have')}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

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
