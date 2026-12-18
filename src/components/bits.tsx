import { clsx } from 'clsx';
import { Clock3 } from 'lucide-react';
import type { BlanketRequest, Board, CandidateReason, Volunteer } from '../api/types';
import { mmss } from '../lib/format';
import { requestLook, volunteerLook } from '../lib/states';
import { useNow, useSession } from '../state/session';
import { Tag } from './ui';

export function RequestTag({ r }: { r: BlanketRequest }) {
  const look = requestLook[r.status];
  return (
    <Tag tone={look.tone} icon={look.icon} line={look.line}>
      {look.label}
    </Tag>
  );
}

/** “30 target − 15 on hand − 5 inbound = 10 more” */
export function Arithmetic({ target, onHand, inbound, systemInbound = 0, result, className }: { target: number; onHand: number; inbound: number; systemInbound?: number; result: number; className?: string }) {
  return (
    <p className={clsx('num flex flex-wrap items-baseline gap-x-1.5 text-[15px] text-muted', className)}>
      <span>
        <b className="text-ink">{target}</b> target
      </span>
      <span aria-hidden>−</span>
      <span>
        <b className="text-ink">{onHand}</b> on hand
      </span>
      <span aria-hidden>−</span>
      <span>
        <b className="text-ink">{inbound}</b> inbound
      </span>
      {systemInbound > 0 && (
        <>
          <span aria-hidden>−</span>
          <span>
            <b className="text-ink">{systemInbound}</b> already on the way
          </span>
        </>
      )}
      <span aria-hidden>=</span>
      <span className="font-bold text-frost-800">
        <b className="text-[18px]">{result}</b> more
      </span>
    </p>
  );
}

export function WhyList({ ranking, compact }: { ranking: CandidateReason[]; compact?: boolean }) {
  const { select, selection } = useSession();
  const ranked = ranking.filter((c) => c.eligible);
  const skipped = ranking.filter((c) => !c.eligible);
  return (
    <ol className="flex flex-col">
      {ranked.map((c) => (
        <li key={c.volunteerId}>
          <button
            onClick={() => select({ ...selection, volunteerId: c.volunteerId })}
            className={clsx('flex w-full items-start gap-3 rounded-xl px-2 py-2.5 text-left hover:bg-frost-50', selection.volunteerId === c.volunteerId && 'bg-frost-50')}
          >
            <span className={clsx('num grid size-7 shrink-0 place-items-center rounded-full text-[14px] font-bold', c.rank === 1 ? 'bg-frost-700 text-white' : 'bg-frost-100 text-frost-800')}>{c.rank}</span>
            <span className="min-w-0 flex-1">
              <span className="flex items-baseline justify-between gap-2">
                <b>{c.name}</b>
                <span className="num text-[14px] text-muted">
                  {c.toHub} + {c.toShelter} = <b className="text-ink">{c.total} min</b>
                </span>
              </span>
              <span className="block text-[14px] leading-snug text-muted">{c.reason}</span>
            </span>
          </button>
        </li>
      ))}
      {!compact && skipped.length > 0 && <li className="mt-2 mb-1 px-2 text-[13px] font-semibold tracking-wide text-muted">Skipped</li>}
      {!compact &&
        skipped.map((c) => (
          <li key={c.volunteerId} className="flex items-start gap-3 px-2 py-2">
            <span className="grid size-7 shrink-0 place-items-center rounded-full border-2 border-dashed border-frost-200 text-[14px] font-bold text-muted" aria-hidden>
              –
            </span>
            <span className="min-w-0 flex-1">
              <b className="text-muted">{c.name}</b>
              <span className="block text-[14px] leading-snug text-muted">{c.reason}</span>
            </span>
          </li>
        ))}
    </ol>
  );
}

export function VolunteerRow({ v, board }: { v: Volunteer; board: Board }) {
  const { selection, select } = useSession();
  const now = useNow(1000);
  const look = volunteerLook[v.state];
  const isSel = selection.volunteerId === v.id;
  const trip = board.trips.find((t) => t.id === v.activeTripId);
  return (
    <button
      onClick={() => select({ ...selection, volunteerId: isSel ? undefined : v.id })}
      className={clsx('flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors', isSel ? 'bg-frost-100 ring-2 ring-frost-300' : 'hover:bg-frost-50')}
    >
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <b className="text-[15px]">{v.name}</b>
          <span className="num text-[13px] text-muted">cap {v.capacity}</span>
        </span>
        <span className="block text-[13px] text-muted">
          {v.tripsToday} trip{v.tripsToday === 1 ? '' : 's'} today
          {v.state !== 'cooldown' && v.pairCount === 1 && ' · 1 more before a rest'}
          {trip && ` · carrying ${trip.custody}`}
        </span>
      </span>
      <Tag tone={look.tone} icon={look.icon} line={look.line}>
        {v.state === 'cooldown' && v.cooldownUntil ? (
          <span className="num inline-flex items-center gap-1">
            Resting · {mmss(v.cooldownUntil - now)} left
          </span>
        ) : (
          look.label
        )}
      </Tag>
    </button>
  );
}

export function Deadline({ until, label }: { until: number; label: string }) {
  const now = useNow();
  const left = until - now;
  return (
    <span className={clsx('num inline-flex items-center gap-1.5 text-[14px] font-semibold', left < 30_000 ? 'text-berry-700' : 'text-marigold-700')}>
      <Clock3 className="size-4" aria-hidden />
      {left > 0 ? `${mmss(left)} ${label}` : 'deciding…'}
    </span>
  );
}
