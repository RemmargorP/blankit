import { clsx } from 'clsx';
import { ScrollText } from 'lucide-react';
import { useState } from 'react';
import type { Board, Trip } from '../api';
import { RequestTag } from '../components/bits';
import { Empty, Panel, Stitch, Tag } from '../components/ui';
import { blankets, clock } from '../lib/format';
import { useSession } from '../state/session';

export function Filters<T extends string>({ options, value, onChange }: { options: { id: T; label: string }[]; value: T; onChange: (v: T) => void }) {
  return (
    <div role="tablist" aria-label="Filter" className="mb-4 flex flex-wrap gap-2">
      {options.map((f) => (
        <button key={f.id} role="tab" aria-selected={value === f.id} onClick={() => onChange(f.id)} className={clsx('h-9 rounded-full px-4 text-[14px] font-semibold transition-colors', value === f.id ? 'bg-frost-700 text-white' : 'bg-white text-frost-800 ring-1 ring-frost-200 hover:bg-frost-50')}>
          {f.label}
        </button>
      ))}
    </div>
  );
}

const day = (ms: number) => `${new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}, ${clock(ms)}`;

/** Each person's own history: orders for a hub, requests for a shelter, trips for a volunteer. */
export function ActivityView() {
  const { board, actor } = useSession();
  if (!board || !actor) return <div className="h-96 animate-pulse rounded-[var(--radius-quilt)] bg-white/70" />;
  return (
    <div className="mx-auto max-w-[880px]">
      <h1 className="mb-5 text-[28px] leading-tight font-bold">{actor.role === 'hub' ? 'Order history' : actor.role === 'shelter' ? 'Your requests' : 'Your trips'}</h1>
      {actor.role === 'shelter' ? <Requests board={board} /> : <Trips board={board} trips={board.trips.filter((t) => actor.role === 'volunteer' || !actor.hubId || actor.main || t.hubId === actor.hubId)} hub={actor.role === 'hub'} main={!!actor.main} />}
    </div>
  );
}

function Requests({ board }: { board: Board }) {
  const [filter, setFilter] = useState<'all' | 'open' | 'done' | 'cancelled'>('all');
  const kind = (s: string) => (s === 'CANCELLED' ? 'cancelled' : s === 'DELIVERED' || s === 'PARTIAL' ? 'done' : 'open');
  const items = [...board.requests].sort((a, b) => b.createdAt - a.createdAt).filter((r) => filter === 'all' || kind(r.status) === filter);
  return (
    <>
      <Filters value={filter} onChange={setFilter} options={[{ id: 'all', label: 'All' }, { id: 'open', label: 'Open' }, { id: 'done', label: 'Delivered' }, { id: 'cancelled', label: 'Cancelled' }]} />
      <Panel>
        {items.length === 0 ? (
          <Empty icon={ScrollText} title="Nothing here yet" />
        ) : (
          items.map((r, i) => (
            <div key={r.id}>
              {i > 0 && <Stitch className="my-4" />}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-[16px] font-bold">{r.status === 'CANCELLED' ? 'Cancelled request' : `${blankets(r.quantity)} asked for`}</p>
                  <p className="text-[14px] text-muted">
                    {day(r.createdAt)} · {r.delivered} received
                  </p>
                </div>
                <RequestTag r={r} />
              </div>
            </div>
          ))
        )}
      </Panel>
    </>
  );
}

function Trips({ board, trips, hub, main }: { board: Board; trips: Trip[]; hub: boolean; main: boolean }) {
  const [filter, setFilter] = useState<'all' | 'active' | 'done'>('all');
  const items = [...trips].sort((a, b) => b.createdAt - a.createdAt).filter((t) => t.status !== 'CANCELLED' && (filter === 'all' || (t.status === 'COMPLETED') === (filter === 'done')));
  const name = (id: string) => board.places.find((p) => p.id === id)?.name ?? id;
  const state = { RESERVED: 'To pick up', LOADED: 'On the way', RETURNING: 'Returning', COMPLETED: 'Completed', CANCELLED: 'Cancelled' };
  return (
    <>
      <Filters value={filter} onChange={setFilter} options={[{ id: 'all', label: 'All' }, { id: 'active', label: hub ? 'In progress' : 'Current' }, { id: 'done', label: 'Completed' }]} />
      <Panel>
        {items.length === 0 ? (
          <Empty icon={ScrollText} title={hub ? 'No orders yet' : 'No trips yet'} />
        ) : (
          items.map((t, i) => {
            const drops = t.stops.filter((s) => s.kind === 'drop' && s.status !== 'skipped');
            return (
              <div key={t.id}>
                {i > 0 && <Stitch className="my-4" />}
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="text-[16px] font-bold">{drops.length ? drops.map((s) => `${s.status === 'done' ? (s.actual ?? s.allocated) : s.allocated} to ${name(s.placeId)}`).join(', ') : 'Nothing delivered'}</p>
                    <p className="text-[14px] text-muted">
                      {day(t.createdAt)}
                      {hub ? ` · ${board.volunteers.find((v) => v.id === t.volunteerId)?.name}` : ` · from ${name(t.hubId)}`}
                      {hub && main && ` · ${name(t.hubId)}`}
                      {t.status === 'COMPLETED' && ` · ${t.returned} returned`}
                    </p>
                  </div>
                  <Tag tone={t.status === 'COMPLETED' ? 'pine' : t.status === 'RESERVED' ? 'frost' : 'deep'}>{state[t.status]}</Tag>
                </div>
              </div>
            );
          })
        )}
      </Panel>
    </>
  );
}
