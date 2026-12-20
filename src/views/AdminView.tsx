import { PackagePlus, RefreshCw, ScrollText, Truck } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api, type AuditEntry, type Board } from '../api';
import { StockBar } from '../components/StockBar';
import { Button, Empty, Panel, Stepper, Stitch, Tag } from '../components/ui';
import { clock } from '../lib/format';
import { useSession } from '../state/session';
import { Filters } from './ActivityView';
import { AdminOverview } from './AdminOverview';

const tone = { ok: 'frost', system: 'quiet', conflict: 'marigold', rejected: 'berry' } as const;
const label = { ok: 'Done', system: 'Automatic', conflict: 'Conflict', rejected: 'Rejected' } as const;

/** For the admin login and the main hub only. */
export function AdminView({ page = 'overview' }: { page?: 'overview' | 'stock' | 'log' }) {
  const { board, actor } = useSession();
  // A hub login other than the main one never gets the whole network.
  if (!board || !actor?.main) return <div className="h-96 animate-pulse rounded-[var(--radius-quilt)] bg-white/70" />;
  return (
    <div className={page === 'overview' ? 'mx-auto max-w-[1320px]' : 'mx-auto max-w-[960px]'}>
      <h1 className="mb-5 text-[28px] leading-tight font-bold">{{ overview: 'Overview', stock: 'Stock', log: 'API and data' }[page]}</h1>
      {page === 'overview' && <AdminOverview board={board} />}
      {page === 'stock' && (board.network && api.moveStock ? <HubStock board={board} /> : <p className="text-[15px] text-muted">There is only one hub here.</p>)}
      {page === 'log' && <Log board={board} />}
    </div>
  );
}

function Log({ board }: { board: Board }) {
  const [filter, setFilter] = useState<'all' | AuditEntry['outcome']>('all');
  const [log, setLog] = useState<AuditEntry[] | null>(api.getActivity ? null : board.audit);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    if (!api.getActivity) return setLog(board.audit);
    setBusy(true);
    setLog(await api.getActivity(board).catch(() => []));
    setBusy(false);
  }, [board]);
  useEffect(() => {
    load();
    // Loaded on opening and on Refresh only: every read costs several database lookups.
  }, []);
  const items = [...(log ?? [])].reverse().filter((a) => filter === 'all' || a.outcome === filter || (filter === 'conflict' && a.outcome === 'rejected'));

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-[19px] font-bold">API calls and data writes</h2>
        <Button size="sm" variant="secondary" icon={RefreshCw} busy={busy} onClick={load}>
          Refresh
        </Button>
      </div>
      <Filters value={filter} onChange={setFilter} options={[{ id: 'all', label: 'Everything' }, { id: 'ok', label: 'People' }, { id: 'system', label: 'Dispatcher' }, { id: 'conflict', label: 'Conflicts' }]} />
      <Panel>
        {log === null ? (
          <p className="text-[15px] text-muted">Loading…</p>
        ) : items.length === 0 ? (
          <Empty icon={ScrollText} title="Nothing here yet" />
        ) : (
          items.map((a, i) => (
            <div key={a.id}>
              {i > 0 && <Stitch className="my-3.5" />}
              <p className="flex flex-wrap items-center gap-2 text-[15px]">
                <time className="num text-[14px] text-muted">{clock(a.at)}</time>
                <b>{a.actorName}</b>
                <Tag tone={tone[a.outcome]}>{label[a.outcome]}</Tag>
              </p>
              <p className="mt-1 text-[15px]">{a.summary}</p>
              {(a.write || a.records) && (
                <div className="mt-2 rounded-lg bg-frost-50 px-3 py-2 font-mono text-[12.5px] leading-relaxed break-words text-frost-800">
                  {a.write && <p>{a.write}</p>}
                  {a.records && <p>DynamoDB: {a.records}</p>}
                </div>
              )}
            </div>
          ))
        )}
      </Panel>
    </div>
  );
}

/** Every shelf at a glance, plus donations in and transfers out. */
function HubStock({ board }: { board: Board }) {
  const { run, pending, actor } = useSession();
  const [to, setTo] = useState('');
  const [count, setCount] = useState(10);
  const own = board.network!.find((h) => h.hubId === actor?.hubId);
  const target = board.network!.find((h) => h.hubId === to);
  const tooMany = !!target && count > (own?.free ?? 0);
  return (
    <Panel title="Stock by hub">
      <ul className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
        {board.network!.map((h) => (
          <li key={h.hubId}>
            <p className="mb-1 text-[14.5px] text-muted">{h.name}</p>
            <StockBar shelf={board.shelves.find((x) => x.hubId === h.hubId)!} size="sm" />
          </li>
        ))}
      </ul>
      <form
        className="mt-5 grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_160px_auto]"
        onSubmit={(e) => {
          e.preventDefault();
          if (count > 0 && !tooMany) run('moveStock', (a, key) => api.moveStock!(a, { quantity: count, toHubId: to || undefined }, { idempotencyKey: key }), { success: target ? `${count} moved to ${target.name}` : `${count} added to ${own?.name}`, intent: `stock:${to}:${count}` });
        }}
      >
        <label className="flex flex-col gap-1.5 text-sm font-semibold text-muted">
          Add or move stock
          <select value={to} onChange={(e) => setTo(e.target.value)} className="h-11 w-full min-w-0 rounded-xl bg-white px-3 text-[15px] text-ink ring-2 ring-frost-200 outline-none focus:ring-frost-400">
            <option value="">New donation</option>
            {board.network!.filter((h) => h.hubId !== actor?.hubId).map((h) => (
              <option key={h.hubId} value={h.hubId}>
                Send to {h.name}
              </option>
            ))}
          </select>
        </label>
        <Stepper label="Blankets" value={count} onChange={setCount} min={1} />
        <Button type="submit" variant="secondary" icon={target ? Truck : PackagePlus} disabled={tooMany} busy={pending === 'moveStock'}>
          {target ? 'Send' : 'Add'}
        </Button>
      </form>
      {tooMany && <p className="mt-2 text-[13.5px] text-berry-700">Only {own?.free} are free at {own?.name}.</p>}
    </Panel>
  );
}
