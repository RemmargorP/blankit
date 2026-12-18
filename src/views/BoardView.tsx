import { clsx } from 'clsx';
import { Inbox, PackageOpen, TriangleAlert } from 'lucide-react';
import type { BlanketRequest, JobOffer } from '../api/types';
import { Arithmetic, Deadline, RequestTag, VolunteerRow, WhyList } from '../components/bits';
import { QuiltMap } from '../components/QuiltMap';
import { Empty, Panel, Stitch, Tag } from '../components/ui';
import { blankets, clock } from '../lib/format';
import { useSession } from '../state/session';

const OPEN: BlanketRequest['status'][] = ['QUEUED', 'MATCHING', 'ASSIGNED', 'IN_TRANSIT', 'NEEDS_RECONFIRM', 'DRAFT'];

export function BoardView() {
  const { board, selection, select } = useSession();
  if (!board) return <BoardSkeleton />;

  const shelterName = (id: string) => board.shelters.find((s) => s.id === id)?.name ?? id;
  const carrierName = (requestId: string) => {
    const t = board.trips.find((x) => x.status !== 'COMPLETED' && x.status !== 'CANCELLED' && x.stops.some((s) => s.requestId === requestId));
    return board.volunteers.find((v) => v.id === t?.volunteerId)?.name ?? 'a volunteer';
  };
  const open = board.requests.filter((r) => OPEN.includes(r.status)).sort((a, b) => a.createdAt - b.createdAt);
  const closed = board.requests.filter((r) => !OPEN.includes(r.status)).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 4);

  const jobOffers = board.offers.filter((o): o is JobOffer => o.kind === 'job');
  const focusReq = board.requests.find((r) => r.id === selection.requestId) ?? open.find((r) => r.status === 'MATCHING') ?? open[0];
  const focusOffer = focusReq ? [...jobOffers].reverse().find((o) => o.requestId === focusReq.id) : [...jobOffers].reverse()[0];
  const pendingOffers = board.offers.filter((o) => o.status === 'PENDING');
  const reviewLots = board.lots.filter((l) => l.bulkReview && l.status !== 'CLOSED');

  return (
    <div className="grid gap-5 xl:grid-cols-[340px_minmax(0,1fr)_370px]">
      {/* Requests rail */}
      <Panel title="Open requests" action={<span className="num text-sm font-semibold text-muted">{open.length}</span>} className="xl:max-h-[calc(100dvh-170px)] xl:overflow-y-auto">
        {open.length === 0 ? (
          <Empty icon={Inbox} title="No open requests">
            Switch to a shelter to raise one. Dispatch starts the moment a shelter confirms.
          </Empty>
        ) : (
          <ul className="flex flex-col">
            {open.map((r, i) => (
              <li key={r.id}>
                {i > 0 && <Stitch className="my-1" />}
                <button onClick={() => select({ ...selection, requestId: r.id })} className={clsx('w-full rounded-xl px-2 py-3 text-left transition-colors', focusReq?.id === r.id ? 'bg-frost-50' : 'hover:bg-frost-50/60')}>
                  <span className="flex items-start justify-between gap-2">
                    <span>
                      <b className="text-[16px]">{shelterName(r.shelterId)}</b>
                      <span className="block text-[13px] text-muted">
                        Receives {clock(r.window.start)}–{clock(r.window.end)}
                        {r.source !== 'regular' && ` · ${r.source === 'fallback' ? 'kept from a declined detour' : 'detour drop'}`}
                      </span>
                    </span>
                    <span className="num text-[22px] font-bold leading-none">{r.quantity}</span>
                  </span>
                  {r.committed > 0 ? (
                    <p className="mt-2 text-[13.5px] text-muted">
                      <b className="num text-frost-800">{r.committed}</b> {r.status === 'IN_TRANSIT' ? 'on' : 'reserved for'} {carrierName(r.id)}’s {r.status === 'IN_TRANSIT' ? 'vehicle' : 'trip'}
                      {r.delivered > 0 && ` · ${r.delivered} delivered`}
                    </p>
                  ) : (
                    r.source === 'regular' && <Arithmetic className="mt-2 text-[13.5px]" target={r.target} onHand={r.onHand} inbound={r.externalInbound} systemInbound={r.systemInbound} result={r.netNeed} />
                  )}
                  <span className="mt-2.5 flex flex-wrap items-center gap-2">
                    <RequestTag r={r} />
                    {r.bulk && <Tag tone="marigold">Bulk · call before loading</Tag>}
                    {r.bulkReview && <Tag tone="berry" icon={TriangleAlert}>Review {r.bulkReview.from} → {r.bulkReview.to}</Tag>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {closed.length > 0 && (
          <div className="mt-5">
            <p className="mb-2 text-[13px] font-semibold text-muted">Recently closed</p>
            <ul className="flex flex-col gap-1.5">
              {closed.map((r) => (
                <li key={r.id} className="flex items-center justify-between gap-2 text-[14px]">
                  <span>
                    {shelterName(r.shelterId)} · <span className="num">{r.delivered}</span>/<span className="num">{r.quantity}</span>
                  </span>
                  <RequestTag r={r} />
                </li>
              ))}
            </ul>
          </div>
        )}
      </Panel>

      {/* Map + volunteers */}
      <div className="flex min-w-0 flex-col gap-5">
        <Panel padded={false} className="overflow-hidden">
          <div className="flex items-center justify-between gap-3 px-5 pt-4 pb-3">
            <div>
              <h2 className="text-[19px] font-bold">Central Bhopal</h2>
              <p className="text-[13.5px] text-muted">Six volunteers · positions and travel times simulated</p>
            </div>
            {selection.volunteerId && (
              <button className="text-[14px] font-semibold text-frost-700 hover:underline" onClick={() => select({ ...selection, volunteerId: undefined })}>
                Clear selection
              </button>
            )}
          </div>
          <QuiltMap board={board} className="aspect-[16/10] w-full" />
        </Panel>
        <Panel title="Volunteers" action={<span className="text-[13px] text-muted">Two trips, then {board.config.cooldownMinutes} min rest</span>}>
          <div className="grid gap-1 md:grid-cols-2">
            {board.volunteers.map((v) => (
              <VolunteerRow key={v.id} v={v} board={board} />
            ))}
          </div>
        </Panel>
      </div>

      {/* Decisions */}
      <div className="flex flex-col gap-5">
        <Panel title={focusOffer ? `Why ${board.volunteers.find((v) => v.id === focusOffer.volunteerId)?.name}` : 'Dispatch decisions'}>
          {focusOffer ? (
            <>
              <p className="mb-3 text-[14px] text-muted">
                {focusReq && focusReq.id === focusOffer.requestId && focusReq.quantity !== focusOffer.quantity
                  ? `Dispatched ${focusOffer.quantity} · ${shelterName(focusOffer.shelterId)} cut to ${focusReq.quantity} · `
                  : `${blankets(focusOffer.quantity)}${focusOffer.buffer > 0 ? ` + ${focusOffer.buffer} buffer` : ''} for ${shelterName(focusOffer.shelterId)} · `}
                ranked by time to hub + time to shelter; within 5 min of the fastest, fewer trips today wins.
              </p>
              <WhyList ranking={focusOffer.ranking} />
              <Stitch className="my-3" />
              <p className="text-[14px]">
                <b>Offer {focusOffer.status.toLowerCase()}</b>
                {focusOffer.status === 'PENDING' ? (
                  <span className="ml-2">
                    <Deadline until={focusOffer.expiresAt} label="to answer" />
                  </span>
                ) : (
                  focusOffer.resolution && focusOffer.resolution.toLowerCase() !== focusOffer.status.toLowerCase() && <span className="text-muted"> · {focusOffer.resolution}</span>
                )}
              </p>
            </>
          ) : focusReq ? (
            <p className="text-[15px] text-muted">
              {focusReq.status === 'QUEUED'
                ? board.inventory.free < focusReq.quantity - focusReq.committed
                  ? `Waiting for stock: ${board.inventory.free} free at the hub.`
                  : 'No eligible volunteer right now. The request stays queued and is retried as volunteers free up.'
                : 'No offer has been made for this request yet.'}
            </p>
          ) : (
            <Empty icon={PackageOpen} title="Nothing to decide">
              When a shelter confirms a need, the ranking and every skipped volunteer show up here.
            </Empty>
          )}
        </Panel>

        <Panel title="Live offers" action={<span className="num text-sm font-semibold text-muted">{pendingOffers.length}</span>}>
          {pendingOffers.length === 0 ? (
            <p className="text-[15px] text-muted">No offers waiting on anyone.</p>
          ) : (
            <ul className="flex flex-col gap-3">
              {pendingOffers.map((o) => (
                <li key={o.id} className="rounded-xl border-2 border-dashed border-marigold-300 bg-marigold-50 px-3.5 py-3">
                  <p className="flex items-center justify-between gap-2">
                    <b>{board.volunteers.find((v) => v.id === o.volunteerId)?.name}</b>
                    <Deadline until={o.expiresAt} label="left" />
                  </p>
                  <p className="text-[14px] text-marigold-700">
                    {o.kind === 'job' ? `Job: ${blankets(o.quantity)} → ${shelterName(o.shelterId)}` : `Detour: ${o.quantity} spare → ${shelterName(o.shelterId)}, +${o.detourMinutes} min`}
                  </p>
                </li>
              ))}
            </ul>
          )}
          {reviewLots.length > 0 && (
            <div className="mt-4 rounded-xl bg-berry-50 p-3.5 ring-1 ring-berry-500/30">
              <p className="flex items-center gap-2 font-semibold text-berry-700">
                <TriangleAlert className="size-4" aria-hidden /> Bulk review
              </p>
              {reviewLots.map((l) => (
                <p key={l.id} className="mt-1 text-[14px] text-berry-700">
                  {l.reason}: {l.unallocated} returning to hub, not offered to other shelters.
                </p>
              ))}
            </div>
          )}
        </Panel>
      </div>
    </div>
  );
}

function BoardSkeleton() {
  return (
    <div className="grid animate-pulse gap-5 xl:grid-cols-[340px_1fr_370px]">
      {[0, 1, 2].map((i) => (
        <div key={i} className="h-[520px] rounded-[var(--radius-quilt)] bg-white/70" />
      ))}
    </div>
  );
}
