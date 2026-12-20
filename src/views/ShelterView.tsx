import { clsx } from 'clsx';
import { AnimatePresence, motion } from 'motion/react';
import { BadgeCheck, CheckCheck, Gift, HandHeart, Hourglass, PackageCheck, Pencil, PhoneCall, RotateCcw, Snowflake, TriangleAlert, Truck, Undo2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type BlanketRequest, type Board, type DetourOffer, type SurplusOpportunity, type UrgentCall } from '../api';
import { Arithmetic, Deadline, RequestTag } from '../components/bits';
import { Button, Checkbox, Count, Empty, Field, Panel, Stepper, Stitch, Tag } from '../components/ui';
import { blankets, clock, hhmm, todayAt } from '../lib/format';
import { useNow, useSession } from '../state/session';

const ACTIVE: BlanketRequest['status'][] = ['DRAFT', 'NEEDS_RECONFIRM', 'QUEUED', 'MATCHING', 'ASSIGNED', 'IN_TRANSIT'];

export function ShelterView() {
  const { board, actor, surplus, urgent } = useSession();
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [formRound, setFormRound] = useState(0);

  if (!board || !actor?.shelterId) return <div className="h-96 animate-pulse rounded-[var(--radius-quilt)] bg-white/70" />;
  const shelter = board.shelters.find((s) => s.id === actor.shelterId)!;
  const requests = [...board.requests].sort((a, b) => b.createdAt - a.createdAt);
  const active = requests.filter((r) => ACTIVE.includes(r.status));
  const past = requests.filter((r) => !ACTIVE.includes(r.status));
  const detours = board.offers.filter((o): o is DetourOffer => o.kind === 'detour').sort((a, b) => b.issuedAt - a.issuedAt);
  const editingReq = editing && editing !== 'new' ? board.requests.find((r) => r.id === editing) : undefined;
  const pickups = board.trips.flatMap((t) => t.stops.filter((s) => s.kind === 'collect' && s.status === 'pending' && s.shelterId === actor.shelterId).map((s) => ({ trip: t, stop: s })));
  const formOpen = editing !== null || active.length === 0;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[34px] leading-none font-extrabold">{shelter.name}</h1>
          <p className="mt-2 flex items-center gap-2 text-[15px] text-muted">
            {shelter.area}
            <Tag tone="pine" icon={BadgeCheck}>
              Verified
            </Tag>
          </p>
        </div>
        {!formOpen && (
          <Button icon={Snowflake} onClick={() => setEditing('new')}>
            Ask for blankets
          </Button>
        )}
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,440px)_minmax(0,1fr)] [&>*]:min-w-0">
        {formOpen ? (
          <RequestForm key={`${editing ?? 'new'}:${formRound}`} board={board} request={editingReq} onDone={() => setEditing(null)} onStale={() => setFormRound((n) => n + 1)} canClose={active.length > 0 || editing !== null} />
        ) : (
          <InboundSummary board={board} />
        )}

        <div className={clsx('flex flex-col gap-5', (urgent.length > 0 || pickups.length > 0) && 'max-lg:order-first')}>
          {urgent.map((call) => (
            <UrgentCallCard key={`${call.tripId}:${call.quantity}`} call={call} board={board} />
          ))}
          {pickups.map(({ trip, stop }) => (
            <Panel key={stop.id} className="ring-2 ring-frost-300">
              <Tag tone="deep" icon={HandHeart}>
                You’re helping
              </Tag>
              <p className="mt-3 font-display text-[22px] font-bold">
                Have {blankets(stop.allocated)} ready for {board.volunteers.find((v) => v.id === trip.volunteerId)?.name}
              </p>
              <p className="mt-1 text-[15px] text-muted">We ask for the same number back for you as soon as they’re collected. You go first in the queue.</p>
            </Panel>
          ))}
          <AnimatePresence>{surplus.length > 0 && <SurplusPopup key={surplus[0].lotId} opp={surplus[0]} />}</AnimatePresence>
          {detours.slice(0, 3).map((o) => (
            <DetourStatus key={o.id} offer={o} board={board} />
          ))}
          {active.length === 0 && detours.length === 0 && surplus.length === 0 && urgent.length === 0 && pickups.length === 0 && (
            <Empty icon={Snowflake} title="No active requests">
              Tell us how many blankets you need and when you can receive them. We work out the shortfall and find a volunteer.
            </Empty>
          )}
          {active.map((r) => (
            <RequestCard key={r.id} r={r} board={board} onEdit={() => setEditing(r.id)} />
          ))}
          {past.length > 0 && (
            <Panel title="Earlier">
              <ul className="flex flex-col gap-2.5">
                {past.slice(0, 8).map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 text-[15px]">
                    <span>
                      <span className="num font-bold">{r.delivered}</span> of <span className="num">{r.quantity}</span> delivered · {clock(r.createdAt)}
                      {r.source !== 'regular' && <span className="text-muted"> · {r.source === 'surplus' ? 'spare stock' : 'kept request'}</span>}
                    </span>
                    <RequestTag r={r} />
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </div>
      </div>

    </div>
  );
}

/* ------------------------------------------------------------------ */

function RequestForm({ board, request, onDone, onStale, canClose }: { board: Board; request?: BlanketRequest; onDone: () => void; onStale: () => void; canClose: boolean }) {
  const { run, pending, serverNow } = useSession();
  const now = serverNow();
  // The version these fields were filled from. Polling keeps `request` fresh, so sending
  // request.version would silently overwrite someone else's edit.
  const [openedVersion] = useState(request?.version);
  const latestVersion = useRef(request?.version);
  latestVersion.current = request?.version;
  const onTheWay = useMemo(
    () => board.requests.filter((r) => r.id !== request?.id && r.status !== 'CANCELLED').reduce((n, r) => n + r.committed, 0),
    [board.requests, request?.id],
  );
  const [target, setTarget] = useState(request?.target ?? 30);
  const [onHand, setOnHand] = useState(request?.onHand ?? 0);
  const [inbound, setInbound] = useState(request?.externalInbound ?? (api.mode === 'aws' ? onTheWay : 0));
  const [start, setStart] = useState(hhmm(request?.window.start ?? now));
  const [end, setEnd] = useState(hhmm(request?.window.end ?? now + 3 * 3600_000));
  const [confirmed, setConfirmed] = useState(false);
  const [urgent, setUrgent] = useState(request?.urgent ?? false);

  // The AWS backend works out the shortage from these fields alone, so blankets already
  // coming through Blankit are pre-filled as inbound instead of subtracted separately.
  const systemInbound = api.mode === 'aws' ? 0 : onTheWay;
  const need = Math.max(0, target - onHand - inbound - systemInbound);
  const winStart = todayAt(now, start);
  let winEnd = todayAt(now, end);
  if (winEnd <= winStart) winEnd += 24 * 3600_000;
  const bulk = need >= board.config.bulkThreshold;
  const moving = request && (request.status === 'IN_TRANSIT' || request.status === 'ASSIGNED');
  const bulkCut = api.mode === 'aws' && !!request && request.target - target >= 100 && target * 2 <= request.target;
  const changed = request && need !== request.quantity;
  // More than is already coming. Nearby shelters can fill the gap, but only for a delivery that is under way.
  const short = api.promiseHelp && moving ? need - request.delivered - request.committed : 0;

  useEffect(() => setConfirmed(false), [target, onHand, inbound, start, end, urgent]);

  const submit = async () => {
    const r = await run(
      'submitRequest',
      (a, key) => api.submitRequest(a, { requestId: request?.id, draft: { target, onHand, externalInbound: inbound, window: { start: winStart, end: winEnd }, bulkCutConfirmed: bulkCut, urgent: api.promiseHelp && moving ? urgent && short > 0 : undefined }, confirm: true }, { idempotencyKey: key, expectedVersion: openedVersion }),
      { success: request ? (changed ? `Updated to ${need}` : 'Reconfirmed') : `Confirmed: ${blankets(need)}`, intent: `submit:${request?.id ?? 'new'}:${target}:${onHand}:${inbound}:${start}:${end}:${urgent}` },
    );
    if (r) onDone();
    else if (latestVersion.current !== openedVersion) onStale(); // refill from the latest numbers
  };

  return (
    <Panel
      title={request ? 'Change this request' : 'Ask for blankets'}
      action={
        canClose && (
          <button onClick={onDone} className="grid size-9 place-items-center rounded-xl text-muted hover:bg-frost-50" aria-label="Close form">
            <X className="size-5" />
          </button>
        )
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (confirmed && need > 0) submit();
        }}
        className="flex flex-col gap-5"
      >
        {moving && (
          <p className="rounded-xl bg-frost-50 p-3.5 text-[14.5px] leading-snug ring-1 ring-frost-200">
            <b>Blankets are already {request.status === 'IN_TRANSIT' ? 'on the way' : 'reserved'}.</b> Asking for fewer frees the rest for another shelter or sends them back to the hub. {api.mode === 'aws' ? request.status === 'IN_TRANSIT' ? 'For more than the volunteer already has spare, mark it urgent below, or make a new request after this delivery.' : 'Asking for more adds what the volunteer can still carry. Make a new request for the rest after this delivery.' : 'Asking for more uses spare blankets already on the vehicle first; anything beyond that becomes a separate request.'}
          </p>
        )}
        <Stepper label="Blankets you need by the deadline" value={target} onChange={setTarget} size="lg" />
        <div className="grid grid-cols-2 gap-4">
          <Stepper label="Usable on hand now" value={onHand} onChange={setOnHand} />
          <Stepper label="Confirmed from elsewhere" value={inbound} onChange={setInbound} />
        </div>
        {systemInbound > 0 && (
          <p className="text-[14px] text-muted">
            <span className="num font-bold text-ink">{systemInbound}</span> more are already on the way through Blankit and are counted for you.
          </p>
        )}
        {api.mode === 'aws' && !request && onTheWay > 0 && (
          <p className="text-[14px] text-muted">
            “Confirmed from elsewhere” already includes <span className="num font-bold text-ink">{onTheWay}</span> on the way through Blankit.
          </p>
        )}
        <p className="-mt-2 text-[13.5px] text-muted">Only count stock arriving before your deadline. Spare-stock offers you’re still waiting on don’t count.</p>

        <div className="grid grid-cols-2 gap-4">
          <Field label="Can receive from">
            <input type="time" value={start} onChange={(e) => setStart(e.target.value)} className="num h-11 rounded-xl bg-white px-3 text-lg font-bold ring-2 ring-frost-200 outline-none focus:ring-frost-400" />
          </Field>
          <Field label="Until">
            <input type="time" value={end} onChange={(e) => setEnd(e.target.value)} className="num h-11 rounded-xl bg-white px-3 text-lg font-bold ring-2 ring-frost-200 outline-none focus:ring-frost-400" />
          </Field>
        </div>

        <div className="rounded-2xl bg-frost-50 p-4">
          <p className="text-[13px] font-semibold text-muted">How we worked it out</p>
          <Arithmetic className="mt-1" target={target} onHand={onHand} inbound={inbound} systemInbound={systemInbound} result={need} />
          {need === 0 && <p className="mt-2 text-[14px] font-semibold text-pine-700">You’re covered. Nothing to send.</p>}
          {bulk && (
            <p className="mt-2 flex items-start gap-2 text-[14px] text-marigold-700">
              <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
              {api.mode === 'aws' ? 'Bulk request. The team phones your receiving contact, and you record the call here before loading.' : 'Bulk request. The hub will phone your receiving contact before loading.'}
            </p>
          )}
          {bulkCut && (
            <p className="mt-2 flex items-start gap-2 text-[14px] text-marigold-700">
              <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
              That’s a big cut, from {request.target} to {target}. Check it before you confirm.
            </p>
          )}
        </div>

        {short > 0 && (
          <div className="rounded-2xl bg-berry-50 p-4 ring-1 ring-berry-500/30">
            <Checkbox checked={urgent} onChange={setUrgent}>
              <b>This is urgent.</b> Ask nearby shelters to share some of theirs.
            </Checkbox>
          </div>
        )}

        {need > 0 && (
          <Checkbox checked={confirmed} onChange={setConfirmed}>
            We need <b className="num">{need}</b> blankets and can receive them between <b className="num">{start}</b> and <b className="num">{end}</b>.
          </Checkbox>
        )}

        <Button type="submit" size="lg" disabled={!confirmed || need === 0} busy={pending === 'submitRequest'} icon={PackageCheck}>
          {request ? (urgent && short > 0 ? 'Ask for urgent help' : changed ? `Change to ${need} and confirm` : 'Reconfirm') : need > 0 ? `Confirm ${blankets(need)}` : 'Nothing needed'}
        </Button>
      </form>
    </Panel>
  );
}

/* ------------------------------------------------------------------ */

function RequestCard({ r, board, onEdit }: { r: BlanketRequest; board: Board; onEdit: () => void }) {
  const { run, pending } = useSession();
  const [confirmCancel, setConfirmCancel] = useState(false);
  const trip = [...board.trips].reverse().find((t) => t.stops.some((s) => s.requestId === r.id));
  const volunteer = trip ? board.volunteers.find((v) => v.id === trip.volunteerId) : undefined;
  const stop = trip?.stops.find((s) => s.requestId === r.id);
  const offerOut = r.status === 'MATCHING';

  const helpers = trip?.stops.filter((x) => x.kind === 'collect') ?? [];
  const steps: { label: string; done: boolean; current: boolean; note?: string }[] = [
    { label: 'Confirmed', done: true, current: r.status === 'QUEUED', note: r.confirmedAt ? clock(r.confirmedAt) : undefined },
    { label: 'Volunteer found', done: ['ASSIGNED', 'IN_TRANSIT', 'DELIVERED', 'PARTIAL'].includes(r.status), current: r.status === 'MATCHING' || r.status === 'ASSIGNED', note: volunteer?.name },
    { label: 'Loaded at hub', done: ['IN_TRANSIT', 'DELIVERED', 'PARTIAL'].includes(r.status), current: false, note: trip?.loadedAt ? clock(trip.loadedAt) : undefined },
    { label: 'Delivered', done: r.status === 'DELIVERED', current: r.status === 'IN_TRANSIT', note: r.delivered ? `${r.delivered} received` : undefined },
  ];

  return (
    <Panel className={clsx(r.status === 'NEEDS_RECONFIRM' && 'ring-2 ring-berry-500/40')}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <RequestTag r={r} />
            {r.urgent && <Tag tone="berry" icon={TriangleAlert}>Urgent</Tag>}
            {r.restockFor && <Tag tone="frost" icon={HandHeart}>Restock for helping {board.shelters.find((s) => s.id === r.restockFor)?.name}</Tag>}
            {r.source === 'fallback' && <Tag tone="frost">Kept from a spare-stock offer</Tag>}
            {r.source === 'surplus' && <Tag tone="frost" icon={Gift}>Spare stock from a trip</Tag>}
          </div>
          <p className="mt-3 text-[15px] text-muted">
            Receiving {clock(r.window.start)}–{clock(r.window.end)}
            {volunteer && ` · ${volunteer.name} is bringing them`}
          </p>
        </div>
        <div className="flex flex-wrap gap-x-6 gap-y-3">
          <Count n={r.quantity} label="asked for" size="lg" />
          <Count n={r.committed} label="on the way" tone="deep" size="lg" />
          <Count n={r.delivered} label="received" tone="pine" size="lg" />
        </div>
      </div>

      {r.source === 'regular' && <Arithmetic className="mt-3 text-[14px]" target={r.target} onHand={r.onHand} inbound={r.externalInbound} systemInbound={r.systemInbound} result={r.netNeed} />}

      <ol className="mt-5 grid grid-cols-2 gap-x-2 gap-y-4 sm:grid-cols-4" aria-label="Delivery progress">
        {steps.map((s, i) => (
          <li key={s.label} className="flex flex-col gap-2">
            <span className="flex items-center gap-1.5">
              <span className={clsx('grid size-6 shrink-0 place-items-center rounded-full', s.done ? 'bg-frost-700 text-white' : s.current ? 'bg-white ring-2 ring-marigold-400' : 'bg-white ring-2 ring-frost-200')}>
                {s.done ? <CheckCheck className="size-3.5" aria-hidden /> : <span className="num text-[12px] font-bold text-muted">{i + 1}</span>}
              </span>
              {i < steps.length - 1 && (
                <span aria-hidden className="h-[3px] flex-1" style={{ backgroundImage: `linear-gradient(90deg, ${steps[i + 1].done ? 'var(--color-frost-700)' : s.done ? 'var(--color-marigold-400)' : 'var(--color-frost-200)'} 0 55%, transparent 55% 100%)`, backgroundSize: '10px 3px' }} />
              )}
            </span>
            <span className="text-[14px] leading-tight font-semibold">{s.label}</span>
            {s.note && <span className="-mt-1.5 text-[13px] text-muted">{s.note}</span>}
          </li>
        ))}
      </ol>

      {r.urgent && r.quantity > r.delivered + r.committed && <p className="mt-4 text-[14.5px] text-berry-700">Nearby shelters are being asked for {r.quantity - r.delivered - r.committed} more.</p>}
      {helpers.length > 0 && (
        <p className="mt-4 text-[14.5px]">
          {helpers.map((s) => `${s.actual ?? s.allocated} from ${board.places.find((p) => p.id === s.placeId)?.name}`).join(', ')} {helpers.every((s) => s.status === 'done') ? 'collected' : 'being collected'}.
        </p>
      )}
      {offerOut && <p className="mt-4 text-[14px] text-marigold-700">A volunteer is deciding. Blankets are held at the hub for them meanwhile.</p>}
      {r.bulkReview && (
        <p className="mt-4 rounded-xl bg-marigold-50 p-3 text-[14px] text-marigold-700 ring-1 ring-marigold-300">
          You changed {r.bulkReview.from} → {r.bulkReview.to}. The hub will call to confirm you can receive {r.bulkReview.to}; the rest goes back to the hub.
        </p>
      )}
      {r.needsDispatch && <p className="mt-4 text-[14px] text-muted">The hub has your request and approves it next. A volunteer is found after that.</p>}
      {api.mode === 'aws' && r.bulk && !r.bulkContactConfirmed && (r.status === 'ASSIGNED' || r.status === 'NEEDS_RECONFIRM') && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-marigold-50 p-3.5 ring-1 ring-marigold-300">
          <p className="text-[14.5px] text-marigold-700">A load this big needs a phone call first. Record it once you’ve spoken to the team. It lasts 15 minutes.</p>
          <Button variant="secondary" size="sm" icon={PhoneCall} busy={pending === 'phone'} onClick={() => run('phone', (a, key) => api.confirmBulkContact(a, r.id, { idempotencyKey: key, expectedVersion: r.version }), { success: 'Call recorded. Loading can go ahead.' })}>
            We confirmed by phone
          </Button>
        </div>
      )}
      {r.status === 'NEEDS_RECONFIRM' && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-berry-50 p-3.5 ring-1 ring-berry-500/30">
          <p className="text-[14.5px] text-berry-700">
            <b>Please reconfirm.</b> Your confirmation is out of date, so loading is paused until you check the number and window.
          </p>
          <Button variant="danger" icon={RotateCcw} busy={pending === 'reconfirm'} onClick={() => run('reconfirm', (a, key) => api.reconfirm(a, r.id, { idempotencyKey: key, expectedVersion: r.version }), { success: 'Reconfirmed. Loading can go ahead.' })}>
            Still need {r.quantity}
          </Button>
        </div>
      )}

      <Stitch className="mt-5 mb-3" />
      <div className="flex flex-wrap items-center gap-2">
        {!r.locked && <Button variant="secondary" size="sm" icon={Pencil} onClick={onEdit}>
          Change number or window
        </Button>}
        {r.locked && <p className="text-[14px] text-muted">This can’t be changed while the extra stop is under way.</p>}
        {!r.locked && stop?.status !== 'done' &&
          (confirmCancel ? (
            <span className="flex flex-wrap items-center gap-2 rounded-xl bg-berry-50 py-1 pr-1 pl-3 text-[14px] text-berry-700">
              {r.committed ? `${r.committed} on the way will be offered elsewhere or returned.` : 'Cancel this request?'}
              <Button variant="danger" size="sm" busy={pending === 'cancelRequest'} onClick={() => run('cancelRequest', (a, key) => api.cancelRequest(a, r.id, { idempotencyKey: key, expectedVersion: r.version }), { success: 'Request cancelled' })}>
                Yes, cancel
              </Button>
              <Button variant="quiet" size="sm" onClick={() => setConfirmCancel(false)}>
                Keep it
              </Button>
            </span>
          ) : (
            <Button variant="quiet" size="sm" icon={Undo2} onClick={() => setConfirmCancel(true)}>
              Cancel request
            </Button>
          ))}
      </div>
    </Panel>
  );
}

function InboundSummary({ board }: { board: Board }) {
  const committed = board.requests.reduce((n, r) => n + r.committed, 0);
  const delivered = board.requests.reduce((n, r) => n + r.delivered, 0);
  const awaiting = board.offers.filter((o) => o.kind === 'detour' && o.status === 'PENDING').reduce((n, o) => n + o.quantity, 0);
  return (
    <Panel title="Today at a glance">
      <dl className="flex flex-col">
        {[
          { icon: Truck, label: 'Committed and on the way', n: committed, tone: 'text-frost-800' },
          { icon: Hourglass, label: 'Awaiting volunteer (not confirmed)', n: awaiting, tone: 'text-marigold-700' },
          { icon: CheckCheck, label: 'Received today', n: delivered, tone: 'text-pine-700' },
        ].map((x, i) => (
          <div key={x.label}>
            {i > 0 && <Stitch className="my-1" />}
            <div className="flex items-center justify-between py-3">
              <dt className="flex items-center gap-2.5 text-[15px]">
                <x.icon className={clsx('size-5', x.tone)} aria-hidden />
                {x.label}
              </dt>
              <dd className={clsx('num text-[26px] font-bold', x.tone)}>{x.n}</dd>
            </div>
          </div>
        ))}
      </dl>
    </Panel>
  );
}

/* ------------------------------------------------------------------ */

function SurplusPopup({ opp }: { opp: SurplusOpportunity }) {
  const { run, pending } = useSession();
  const [qty, setQty] = useState(Math.min(opp.available, 15));
  const [keep, setKeep] = useState(false);
  const [hidden, setHidden] = useState(false);
  const now = useNow(1000);
  if (hidden || (opp.publishUntil !== undefined && opp.publishUntil <= now)) return null;
  return (
    <motion.aside
      initial={{ opacity: 0, y: 40, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 24 }}
      transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
      aria-label="Spare blankets nearby"
      className="fixed inset-x-3 bottom-3 z-40 rounded-[22px] bg-white p-5 shadow-[var(--shadow-lift)] ring-2 ring-marigold-300 lg:static lg:inset-auto lg:shadow-[var(--shadow-quilt)]"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="flex items-center gap-2 font-display text-[21px] font-bold">
            <Gift className="size-5 text-marigold-400" aria-hidden /> Spare blankets nearby
          </p>
          <p className="mt-1 text-[14.5px] leading-snug text-muted">
            {opp.volunteerName} has <b className="num text-ink">{opp.available}</b> spare blankets from a trip in progress and could stop at your shelter on the way back (about {opp.detourMinutes} extra minutes for them).
          </p>
        </div>
        <button onClick={() => setHidden(true)} className="grid size-8 shrink-0 place-items-center rounded-lg text-muted hover:bg-frost-50" aria-label="Not now">
          <X className="size-4" />
        </button>
      </div>
      <div className="mt-4 max-w-xs">
        <Stepper label={`How many do you want? (1–${opp.available})`} value={qty} onChange={setQty} min={1} max={opp.available} size="lg" />
      </div>
      <p className="mt-4 rounded-xl bg-marigold-50 p-3 text-[14.5px] font-semibold text-marigold-700">The volunteer may decline. Your delivery is not confirmed yet.</p>
      <div className="mt-4">
        <Checkbox checked={keep} onChange={setKeep}>
          If this delivery doesn&apos;t happen, keep this quantity as a regular request.
        </Checkbox>
      </div>
      <div className="mt-5 flex items-center justify-between gap-3">
        {opp.publishUntil !== undefined ? <Deadline until={opp.publishUntil} label="left to ask" /> : <span />}
        <Button
          variant="warm"
          busy={pending === 'claimSurplus'}
          onClick={() =>
            run('claimSurplus', (a, key) => api.claimSurplus(a, { lotId: opp.lotId, quantity: qty, fallbackOptIn: keep }, { idempotencyKey: key }), {
              success: `Asked for ${qty}. Awaiting volunteer.`,
              intent: `claim:${opp.lotId}:${qty}:${keep}`,
            })
          }
        >
          Ask for {qty}
        </Button>
      </div>
    </motion.aside>
  );
}

/** Another shelter is short while its driver is already on the road. */
function UrgentCallCard({ call, board }: { call: UrgentCall; board: Board }) {
  const { run, pending } = useSession();
  const [qty, setQty] = useState(call.quantity);
  const name = board.shelters.find((s) => s.id === call.shelterId)?.name;
  return (
    <Panel className="ring-2 ring-berry-500/40">
      <Tag tone="berry" icon={TriangleAlert}>
        Urgent
      </Tag>
      <p className="mt-3 font-display text-[22px] font-bold">
        {name} needs {call.quantity} more {call.quantity === 1 ? 'blanket' : 'blankets'}
      </p>
      <p className="mt-1 text-[15px] text-muted">They’re {call.minutes} minutes away. Their driver can collect some of yours, and you get the same number back, first in the queue.</p>
      <div className="mt-4 grid items-end gap-3 sm:grid-cols-[minmax(0,220px)_auto]">
        <Stepper label="How many can you give?" value={qty} onChange={setQty} min={1} max={call.quantity} />
        <Button
          className="justify-self-start"
          icon={HandHeart}
          busy={pending === 'promiseHelp'}
          onClick={() => run('promiseHelp', (a, key) => api.promiseHelp!(a, { tripId: call.tripId, quantity: qty }, { idempotencyKey: key }), { success: `Thank you. ${qty} will be collected.`, intent: `help:${call.tripId}:${call.quantity}:${qty}` })}
        >
          Give {qty}
        </Button>
      </div>
    </Panel>
  );
}

function DetourStatus({ offer: o, board }: { offer: DetourOffer; board: Board }) {
  const v = board.volunteers.find((x) => x.id === o.volunteerId);
  if (o.status === 'PENDING') {
    return (
      <Panel className="outline-2 outline-dashed outline-marigold-400">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <Tag tone="marigold" icon={Hourglass} line="basting">
              Awaiting volunteer
            </Tag>
            <p className="mt-3 font-display text-[22px] font-bold">
              {o.quantity} spare blankets from {v?.name}
            </p>
            <p className="mt-1 text-[15px] font-semibold text-marigold-700">The volunteer may decline. Your delivery is not confirmed yet.</p>
            {o.fallbackOptIn && <p className="mt-1 text-[14px] text-muted">If it doesn’t happen, {o.quantity} will be kept as a regular request.</p>}
          </div>
          <Deadline until={o.expiresAt} label="for them to decide" />
        </div>
      </Panel>
    );
  }
  if (o.status === 'ACCEPTED') {
    return (
      <Panel className="ring-2 ring-frost-300">
        <Tag tone="deep" icon={Truck}>
          Confirmed
        </Tag>
        <p className="mt-3 font-display text-[22px] font-bold">
          {v?.name} is bringing {o.quantity} spare blankets
        </p>
        <p className="mt-1 text-[15px] text-muted">Added to their route at {clock(o.resolvedAt ?? o.issuedAt)}. Track it below.</p>
      </Panel>
    );
  }
  return (
    <Panel>
      <Tag tone="quiet">{o.status === 'DECLINED' ? 'Volunteer declined' : o.status === 'EXPIRED' ? 'No answer in time' : 'Withdrawn'}</Tag>
      <p className="mt-3 text-[16px]">
        The {o.quantity} spare blankets are going back to the hub.{' '}
        {o.fallbackRequestId ? <b>We kept {o.quantity} as a regular request. It’s queued for the next available volunteer and stock.</b> : 'No new request was created.'}
      </p>
    </Panel>
  );
}
