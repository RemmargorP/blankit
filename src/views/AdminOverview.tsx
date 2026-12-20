import { clsx } from 'clsx';
import { ArrowRight, HandHeart, Inbox, ListChecks, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { api, type Actor, type BlanketRequest, type Board, type CandidateReason, type Offer, type StockAsk } from '../api';
import { Deadline, RequestTag } from '../components/bits';
import { OverviewMap } from '../components/OverviewMap';
import { Button, Empty, Panel, StatusDot, Stitch, Tag } from '../components/ui';
import { blankets, clock, mmss } from '../lib/format';
import { volunteerLook } from '../lib/states';
import { useNow, useSession } from '../state/session';
import { Approve, HubAsk } from './HubView';
import { StockBar } from '../components/StockBar';

const HOME = { hub: '/hub', shelter: '/shelter', volunteer: '/volunteer' } as const;
const OPEN: BlanketRequest['status'][] = ['QUEUED', 'MATCHING', 'ASSIGNED', 'IN_TRANSIT', 'NEEDS_RECONFIRM', 'DRAFT'];

/** The whole network on one page: what is happening, who decided it, and who has to act next. */
export function AdminOverview({ board }: { board: Board }) {
  const { selection, select } = useSession();
  const open = board.requests.filter((r) => OPEN.includes(r.status)).sort((a, b) => a.createdAt - b.createdAt);
  const closed = board.requests.filter((r) => !OPEN.includes(r.status)).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 4);
  const focus = board.requests.find((r) => r.id === selection.requestId) ?? open.find((r) => r.ranking) ?? open[0];
  const shelter = (id: string) => board.shelters.find((s) => s.id === id)?.name ?? id;
  const inv = board.inventory;
  const totals = [
    { label: 'In stock', n: inv.free + inv.held + inv.reserved, tone: 'text-ink' },
    { label: 'In transit', n: inv.onVehicles, tone: 'text-frost-700' },
    { label: 'Delivered', n: inv.delivered, tone: 'text-pine-700' },
    { label: 'Open requests', n: open.length, tone: 'text-ink' },
    { label: `of ${board.volunteers.length} drivers online`, n: board.volunteers.filter((v) => v.onShift).length, tone: 'text-ink' },
  ];

  return (
    <div className="flex flex-col gap-5">
      <Panel>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-5 sm:grid-cols-5">
          {totals.map((c) => (
            <div key={c.label} className="flex flex-col-reverse justify-end">
              <dt className="mt-1 text-[13.5px] text-muted">{c.label}</dt>
              <dd className={clsx('num text-[32px] leading-none font-bold', c.tone)}>{c.n}</dd>
            </div>
          ))}
        </dl>
      </Panel>

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_370px]">
        <div className="flex min-w-0 flex-col gap-5">
          <Panel padded={false} className="overflow-hidden">
            <h2 className="px-5 pt-4 pb-3 text-[19px] font-bold">{board.areaName}</h2>
            <OverviewMap board={board} />
            <p className="flex flex-wrap gap-x-5 gap-y-1 px-5 py-3 text-[13.5px] text-muted">
              <Key className="rounded-[4px] bg-frost-700">Hub</Key>
              <Key className="rounded-full bg-marigold-400">Shelter</Key>
              <Key className="rounded-full bg-pine-500">Driver online</Key>
              <Key className="rounded-full bg-frost-500">Driver on a trip</Key>
              <Key className="rounded-full bg-berry-500">Driver offline</Key>
            </p>
          </Panel>

          <Panel title="Stock by hub">
            <ul className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
              {board.shelves.map((h) => (
                <li key={h.hubId}>
                  <p className="mb-1 text-[14.5px] text-muted">{h.name}</p>
                  <StockBar shelf={h} size="sm" />
                </li>
              ))}
            </ul>
          </Panel>

          <Panel title="Requests" action={<span className="num text-[15px] font-bold text-muted">{open.length}</span>}>
            {open.length === 0 ? (
              <Empty icon={Inbox} title="No open requests" />
            ) : (
              <ul>
                {open.map((r, i) => (
                  <li key={r.id}>
                    {i > 0 && <Stitch className="my-1" />}
                    <button aria-pressed={focus?.id === r.id} onClick={() => select({ ...selection, requestId: r.id })} className={clsx('flex w-full flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-xl px-3 py-3 text-left transition-colors', focus?.id === r.id ? 'bg-frost-50' : 'hover:bg-frost-50/60')}>
                      <span>
                        <b className="text-[16px]">{shelter(r.shelterId)}</b>
                        <span className="block text-[13.5px] text-muted">
                          {blankets(r.quantity)}
                          {r.delivered > 0 && `, ${r.delivered} delivered`} · needed by {clock(r.window.end)}
                        </span>
                      </span>
                      <span className="flex flex-wrap gap-2">
                        {r.urgent && <Tag tone="berry" icon={TriangleAlert}>Urgent</Tag>}
                        {r.restockFor && <Tag tone="frost" icon={HandHeart}>Restock, goes first</Tag>}
                        <RequestTag r={r} />
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {closed.length > 0 && (
              <div className="mt-5">
                <p className="mb-2 text-[13.5px] font-semibold text-muted">Recently closed</p>
                <ul className="flex flex-col gap-2">
                  {closed.map((r) => (
                    <li key={r.id} className="flex items-center justify-between gap-2 text-[14px]">
                      <span>
                        {shelter(r.shelterId)} · {r.delivered} of {r.quantity}
                      </span>
                      <RequestTag r={r} />
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </Panel>
        </div>

        <div className="flex min-w-0 flex-col gap-5 max-lg:contents">
          <Next board={board} className="max-lg:order-first" />
          <Panel title={focus ? `Drivers for ${shelter(focus.shelterId)}` : 'Driver choice'}>
            {focus?.ranking ? <Ranking list={focus.ranking} /> : <p className="text-[15px] text-muted">{focus ? 'The search starts when the hub approves.' : 'Who was picked, and why, shows here.'}</p>}
          </Panel>
          <Panel title="Drivers">
            <Drivers board={board} />
          </Panel>
        </div>
      </div>
    </div>
  );
}

const Key = ({ className, children }: { className: string; children: ReactNode }) => (
  <span className="inline-flex items-center gap-1.5">
    <span aria-hidden className={clsx('size-3', className)} /> {children}
  </span>
);

/** Who has to do something now, with a button that opens that person's page. */
function Next({ board, className }: { board: Board; className?: string }) {
  const { actors, setActor } = useSession();
  const nav = useNavigate();
  const person = (id?: string) => actors.find((a) => a.id === id);
  const place = (id: string) => board.places.find((p) => p.id === id)?.name ?? id;
  const driver = (id: string) => board.volunteers.find((v) => v.id === id)?.name ?? id;
  const tied = (o: Offer) => (o.kind === 'job' && o.askedIds) || [o.volunteerId];
  const nearest = (id: string) => {
    const here = board.places.find((p) => p.id === id)!;
    const far = (p: { x: number; y: number }) => Math.hypot(p.x - here.x, p.y - here.y);
    return board.places.filter((p) => p.kind === 'shelter' && p.id !== id).sort((a, b) => far(a) - far(b))[0]?.id;
  };
  const go = (a: Actor) => {
    setActor(a.id);
    nav(HOME[a.role]);
  };

  const steps: { id: string; text: string; who?: Actor; also?: Actor[]; until?: number; approve?: BlanketRequest; ask?: StockAsk }[] = [
    ...board.asks.map((a) => ({ id: a.id, text: `${place(a.hubId)} is low and asked for ${blankets(a.quantity)}.`, who: person(a.hubId), ask: board.shelves.find((h) => h.hubId === a.hubId)?.main ? undefined : a })),
    ...board.requests.filter((r) => r.needsDispatch).map((r) => ({ id: r.id, text: `${place(r.shelterId)} needs ${blankets(r.quantity)}.`, approve: r, who: person(board.shelters.find((s) => s.id === r.shelterId)?.hubId) })),
    ...board.requests.filter((r) => r.status === 'NEEDS_RECONFIRM').map((r) => ({ id: r.id, text: `${place(r.shelterId)} has to confirm again.`, who: person(r.shelterId) })),
    ...board.offers.filter((o) => o.status === 'PENDING').map((o) => ({ id: o.id, text: o.kind === 'job' ? (tied(o).length > 1 ? `${tied(o).map(driver).join(' and ')} are equally close, so they are asked together to take ${o.quantity} to ${place(o.shelterId)}. The first to accept gets it.` : `${driver(o.volunteerId)} is asked to take ${o.quantity} to ${place(o.shelterId)}.`) : `${driver(o.volunteerId)} is asked to drop ${o.quantity} spare at ${place(o.shelterId)}.`, until: o.expiresAt, who: person(o.volunteerId), also: tied(o).slice(1).flatMap((id) => person(id) ?? []) })),
    ...board.requests
      .filter((r) => r.urgent && r.quantity > r.delivered + r.committed)
      .map((r) => ({ id: `urgent:${r.id}`, text: `Urgent: ${place(r.shelterId)} needs ${r.quantity - r.delivered - r.committed} more. A nearby shelter can help.`, who: person(nearest(r.shelterId)) })),
    ...board.trips.flatMap((t) => {
      const stop = t.stops[t.nextStop];
      if (!stop || t.status === 'COMPLETED' || t.status === 'CANCELLED') return [];
      if (board.requests.some((r) => r.status === 'NEEDS_RECONFIRM' && t.stops.some((s) => s.requestId === r.id))) return [];
      const name = driver(t.volunteerId);
      if (stop.kind === 'pickup') return [{ id: t.id, text: `${place(t.hubId)} hands ${t.core} to ${name}.`, who: person(t.hubId) }];
      if (stop.kind === 'collect') return [{ id: t.id, text: `${name} collects ${stop.allocated} from ${place(stop.placeId)}.`, who: person(t.volunteerId) }];
      if (stop.kind === 'drop') return [{ id: t.id, text: `${name} delivers ${stop.allocated} to ${place(stop.placeId)}.`, who: person(t.volunteerId) }];
      return [{ id: t.id, text: t.custody > 0 ? `${name} brings ${t.custody} back to ${place(t.hubId)}.` : `${name} comes back to ${place(t.hubId)} with nothing left.`, who: person(t.hubId) }];
    }),
  ];
  const first = actors.find((a) => a.role === 'shelter');

  return (
    <Panel title="What’s next" className={className}>
      {steps.length === 0 ? (
        <Empty icon={ListChecks} title="Nothing is waiting">
          <p>Start with a shelter that needs blankets.</p>
          {first && (
            <Button className="mt-3" variant="secondary" size="sm" icon={ArrowRight} onClick={() => go(first)}>
              Open {first.name}
            </Button>
          )}
        </Empty>
      ) : (
        <ul>
          {steps.map((s, i) => (
            <li key={s.id}>
              {i > 0 && <Stitch className="my-3.5" />}
              <p className="text-[15px]">{s.text}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {s.ask && <HubAsk ask={s.ask} board={board} size="sm" />}
                {s.approve && api.startDispatch && <Approve r={s.approve} size="sm" />}
                {s.who && (
                  <Button size="sm" variant="secondary" onClick={() => go(s.who!)}>
                    Open {s.who.name}
                  </Button>
                )}
                {s.also?.map((a) => (
                  <Button key={a.id} size="sm" variant="secondary" onClick={() => go(a)}>
                    Open {a.name}
                  </Button>
                ))}
                {s.until && <Deadline until={s.until} label="left" />}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

/** Distance first, then trips today, then how much they carry. */
function Ranking({ list }: { list: CandidateReason[] }) {
  const ranked = list.filter((c) => c.eligible).sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0));
  const skipped = list.filter((c) => !c.eligible);
  return (
    <>
      <p className="mb-3 text-[14px] text-muted">Shortest travel time, then fewest trips today, then who carries the most. Drivers with the same time and trips are asked together.</p>
      <ol className="flex flex-col gap-3">
        {ranked.map((c) => (
          <li key={c.volunteerId} className="flex items-start gap-3">
            <span className={clsx('num grid size-7 shrink-0 place-items-center rounded-full text-[14px] font-bold', c.rank === 1 ? 'bg-frost-700 text-white' : 'bg-frost-100 text-frost-800')}>{c.rank}</span>
            <span className="min-w-0 flex-1">
              <span className="flex items-baseline justify-between gap-2">
                <b>{c.name}</b>
                {c.total !== undefined && <b className="num text-[14px]">{c.total} min</b>}
              </span>
              <span className="block text-[14px] text-muted">{c.reason}</span>
            </span>
          </li>
        ))}
      </ol>
      {skipped.length > 0 && (
        <>
          <p className="mt-4 mb-2 text-[13.5px] font-semibold text-muted">Not available</p>
          <ul className="flex flex-col gap-1.5 text-[14px]">
            {skipped.map((c) => (
              <li key={c.volunteerId} className="flex justify-between gap-3">
                <b>{c.name}</b>
                <span className="text-right text-muted">{c.reason}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

function Drivers({ board }: { board: Board }) {
  const { selection, select } = useSession();
  const now = useNow(1000);
  return (
    <ul className="-mx-2 flex flex-col">
      {board.volunteers.map((v) => {
        const look = volunteerLook[v.state];
        const trip = board.trips.find((t) => t.id === v.activeTripId);
        const chosen = selection.volunteerId === v.id;
        return (
          <li key={v.id}>
            <button aria-pressed={chosen} onClick={() => select({ ...selection, volunteerId: chosen ? undefined : v.id })} className={clsx('flex w-full items-center justify-between gap-3 rounded-xl px-2 py-2.5 text-left transition-colors', chosen ? 'bg-frost-100' : 'hover:bg-frost-50')}>
              <span className="min-w-0">
                <span className="flex items-center gap-2">
                  <StatusDot online={v.onShift} />
                  <b className="text-[15px]">{v.name}</b>
                </span>
                <span className="block text-[13.5px] text-muted">
                  Carries {v.capacity} · {v.tripsToday} trip{v.tripsToday === 1 ? '' : 's'} today{trip && trip.custody > 0 && ` · has ${trip.custody}`}
                </span>
              </span>
              <Tag tone={look.tone} icon={look.icon} line={look.line}>
                {v.state === 'cooldown' && v.cooldownUntil ? `Resting ${mmss(v.cooldownUntil - now)}` : look.label}
              </Tag>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
