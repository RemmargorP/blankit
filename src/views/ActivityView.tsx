import { clsx } from 'clsx';
import { Database, ScrollText } from 'lucide-react';
import { useState } from 'react';
import type { AuditEntry } from '../api';
import { Empty, Panel, Tag } from '../components/ui';
import { clock } from '../lib/format';
import { useSession } from '../state/session';

const FILTERS: { id: 'all' | AuditEntry['outcome']; label: string }[] = [
  { id: 'all', label: 'Everything' },
  { id: 'ok', label: 'People' },
  { id: 'system', label: 'Dispatcher' },
  { id: 'conflict', label: 'Conflicts' },
];

const outcomeTone = { ok: 'frost', system: 'quiet', conflict: 'marigold', rejected: 'berry' } as const;
const outcomeLabel = { ok: 'Done', system: 'Automatic', conflict: 'Conflict', rejected: 'Rejected' } as const;

export function ActivityView() {
  const { board, actor } = useSession();
  const [filter, setFilter] = useState<(typeof FILTERS)[number]['id']>('all');
  const [writesPick, setWrites] = useState<boolean | null>(null);
  const writes = writesPick ?? actor?.role === 'hub';
  if (!board) return <div className="h-96 animate-pulse rounded-[var(--radius-quilt)] bg-white/70" />;
  const items = [...board.audit].reverse().filter((a) => filter === 'all' || a.outcome === filter || (filter === 'conflict' && a.outcome === 'rejected'));

  return (
    <div className="mx-auto max-w-[920px]">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[32px] leading-none font-extrabold">Activity</h1>
          <p className="mt-2 text-[15px] text-muted">Every change, who asked for it, and who acknowledged it. Read-only; nothing here can be edited.</p>
        </div>
        <label className="flex cursor-pointer items-center gap-2 text-[14px] font-semibold text-frost-800">
          <input type="checkbox" checked={writes} onChange={(e) => setWrites(e.target.checked)} className="size-4 accent-frost-700" />
          <Database className="size-4" aria-hidden /> Show DynamoDB writes
        </label>
      </div>
      <div role="tablist" aria-label="Filter activity" className="mb-4 flex flex-wrap gap-2">
        {FILTERS.map((f) => (
          <button key={f.id} role="tab" aria-selected={filter === f.id} onClick={() => setFilter(f.id)} className={clsx('h-9 rounded-full px-4 text-[14px] font-semibold transition-colors', filter === f.id ? 'bg-frost-700 text-white' : 'bg-white text-frost-800 ring-1 ring-frost-200 hover:bg-frost-50')}>
            {f.label}
          </button>
        ))}
      </div>
      <Panel>
        {items.length === 0 ? (
          <Empty icon={ScrollText} title="Nothing yet">
            Actions you take show up here.
          </Empty>
        ) : (
          <ol className="relative">
            <span aria-hidden className="absolute top-2 bottom-2 left-[52px] w-[2px]" style={{ backgroundImage: 'linear-gradient(180deg, var(--color-frost-200) 0 55%, transparent 55% 100%)', backgroundSize: '2px 12px' }} />
            {items.map((a) => (
              <li key={a.id} className="relative grid grid-cols-[44px_20px_minmax(0,1fr)] gap-x-3 py-3">
                <time className="num pt-0.5 text-right text-[14px] font-bold text-muted">{clock(a.at)}</time>
                <span aria-hidden className={clsx('mt-1.5 size-3 justify-self-center rounded-full ring-4 ring-white', a.outcome === 'conflict' || a.outcome === 'rejected' ? 'bg-marigold-400' : a.outcome === 'system' ? 'bg-frost-300' : 'bg-frost-700')} />
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <b className="text-[15px]">{a.actorName}</b>
                    <Tag tone={outcomeTone[a.outcome]}>{outcomeLabel[a.outcome]}</Tag>
                    <span className="text-[13px] text-muted">{a.command}</span>
                  </p>
                  <p className="mt-0.5 text-[15px] leading-snug">{a.summary}</p>
                  {writes && a.write && <p className="mt-1.5 rounded-lg bg-frost-50 px-2.5 py-1.5 font-mono text-[12.5px] leading-snug break-words text-frost-800">{a.write}</p>}
                </div>
              </li>
            ))}
          </ol>
        )}
      </Panel>
    </div>
  );
}
