import { clsx } from 'clsx';
import { Clock3 } from 'lucide-react';
import type { BlanketRequest } from '../api/types';
import { mmss } from '../lib/format';
import { requestLook } from '../lib/states';
import { useNow } from '../state/session';
import { Tag } from './ui';

export function RequestTag({ r }: { r: BlanketRequest }) {
  const look = r.needsDispatch ? { ...requestLook.QUEUED, label: 'Waiting for the hub' } : requestLook[r.status];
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
