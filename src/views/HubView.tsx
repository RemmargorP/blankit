import { clsx } from 'clsx';
import { CheckCircle2, CircleAlert, PhoneCall, RotateCcw, Truck, Warehouse } from 'lucide-react';
import { useState } from 'react';
import { api, type Board, type Trip } from '../api';
import { Button, Checkbox, Empty, Panel, Stepper, Stitch, Tag } from '../components/ui';
import { clock } from '../lib/format';
import { stockLook } from '../lib/states';
import { useSession } from '../state/session';

export function HubView() {
  const { board } = useSession();
  if (!board) return <div className="h-96 animate-pulse rounded-[var(--radius-quilt)] bg-white/70" />;
  const outgoing = board.trips.filter((t) => t.status === 'RESERVED');
  const returning = board.trips.filter((t) => (t.status === 'RETURNING' || t.status === 'LOADED') && t.stops[t.nextStop]?.kind === 'return');
  const onRoad = board.trips.filter((t) => t.status === 'LOADED' && t.stops[t.nextStop]?.kind === 'drop');
  const reviews = board.requests.filter((r) => r.bulkReview);

  return (
    <div className="grid items-start gap-6 xl:grid-cols-[400px_minmax(0,1fr)]">
      <div className="flex flex-col gap-5">
        <Ledger board={board} />
        {reviews.length > 0 && (
          <Panel title="Bulk review">
            <ul className="flex flex-col gap-3">
              {reviews.map((r) => (
                <li key={r.id} className="rounded-xl bg-marigold-50 p-3.5 ring-1 ring-marigold-300">
                  <p className="font-semibold">
                    {board.shelters.find((s) => s.id === r.shelterId)?.name}: {r.bulkReview!.from} → {r.bulkReview!.to}
                  </p>
                  <p className="mt-1 text-[14px] text-marigold-700">Call the receiving contact to confirm they’ll take {r.bulkReview!.to}. The remainder returns here; it is never broadcast to other shelters.</p>
                  <ConfirmCall requestId={r.id} />
                </li>
              ))}
            </ul>
          </Panel>
        )}
      </div>

      <div className="flex flex-col gap-5">
        <Panel title="Check out to volunteers" action={<span className="text-[13px] text-muted">The hub counts stock; the app dispatches</span>}>
          {outgoing.length === 0 ? (
            <Empty icon={Warehouse} title="Nothing to load">
              Accepted trips appear here with the exact count reserved for them.
            </Empty>
          ) : (
            <div className="flex flex-col">
              {outgoing.map((t, i) => (
                <div key={t.id}>
                  {i > 0 && <Stitch className="my-4" />}
                  <CheckoutRow trip={t} board={board} />
                </div>
              ))}
            </div>
          )}
        </Panel>

        <Panel title="Check back in">
          {returning.length === 0 ? (
            <p className="text-[15px] text-muted">No vehicles heading back with stock. Unsent blankets only count as hub stock once you check them in here.</p>
          ) : (
            <div className="flex flex-col">
              {returning.map((t, i) => (
                <div key={t.id}>
                  {i > 0 && <Stitch className="my-4" />}
                  <CheckinRow trip={t} board={board} />
                </div>
              ))}
            </div>
          )}
        </Panel>

        {onRoad.length > 0 && (
          <Panel title="On the road">
            <ul className="flex flex-col gap-2.5">
              {onRoad.map((t) => {
                const v = board.volunteers.find((x) => x.id === t.volunteerId);
                const next = t.stops[t.nextStop];
                return (
                  <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 text-[15px]">
                    <span className="flex items-center gap-2">
                      <Truck className="size-4 text-frost-600" aria-hidden />
                      <b>{v?.name}</b> carrying <span className="num font-bold">{t.custody}</span> → {board.places.find((p) => p.id === next.placeId)?.name}
                    </span>
                    <Tag tone="deep">Loaded {t.loadedAt ? clock(t.loadedAt) : ''}</Tag>
                  </li>
                );
              })}
            </ul>
          </Panel>
        )}
      </div>
    </div>
  );
}

function Ledger({ board }: { board: Board }) {
  const inv = board.inventory;
  const rows = [
    { k: 'available', n: inv.free },
    { k: 'held', n: inv.held },
    { k: 'committed', n: inv.reserved },
    { k: 'carrying', n: inv.onVehicles },
    { k: 'delivered', n: inv.delivered },
  ] as const;
  const inv2 = board.invariant;
  return (
    <Panel title="Blanket ledger">
      <dl className="flex flex-col">
        {rows.map((r, i) => {
          const look = stockLook[r.k];
          return (
            <div key={r.k}>
              {i > 0 && <Stitch className="my-0.5" />}
              <div className="flex items-center justify-between py-2.5">
                <dt className="flex items-center gap-2.5 text-[15px]">
                  <look.icon className={clsx('size-[18px]', look.tone === 'marigold' ? 'text-marigold-400' : look.tone === 'pine' ? 'text-pine-500' : 'text-frost-600')} aria-hidden />
                  {look.label}
                  {(r.k === 'held' || r.k === 'committed') && <span className="text-[12.5px] text-muted">· still at hub</span>}
                </dt>
                <dd className="num text-[24px] font-bold">{r.n}</dd>
              </div>
            </div>
          );
        })}
      </dl>
      <p className="mt-1 flex items-center gap-2 text-[14px] text-muted">
        <RotateCcw className="size-4" aria-hidden /> {inv.returnedToday} checked back in today
      </p>
      <div className={clsx('mt-4 rounded-2xl p-3.5', inv2.ok ? 'bg-pine-50 ring-1 ring-pine-500/25' : 'bg-berry-50 ring-1 ring-berry-500/30')}>
        <p className={clsx('flex items-center gap-2 font-semibold', inv2.ok ? 'text-pine-700' : 'text-berry-700')}>
          {inv2.ok ? <CheckCircle2 className="size-5" aria-hidden /> : <CircleAlert className="size-5" aria-hidden />}
          {inv2.ok ? 'Every blanket accounted for' : 'Counts do not add up'}
        </p>
        <p className="num mt-1 text-[14.5px]">
          {inv2.hub} at hub + {inv2.onVehicles} on vehicles + {inv2.delivered} delivered = <b>{inv2.hub + inv2.onVehicles + inv2.delivered}</b> of {inv2.expected}
        </p>
      </div>
    </Panel>
  );
}

function CheckoutRow({ trip, board }: { trip: Trip; board: Board }) {
  const { run, pending } = useSession();
  const [count, setCount] = useState(trip.reserved);
  const [called, setCalled] = useState(false);
  const v = board.volunteers.find((x) => x.id === trip.volunteerId);
  const drops = trip.stops.filter((s) => s.kind === 'drop' && s.status === 'pending');
  const reqs = drops.map((s) => board.requests.find((r) => r.id === s.requestId)).filter(Boolean);
  const needsCall = reqs.some((r) => r!.bulk && !r!.bulkContactConfirmed);
  const stale = reqs.find((r) => r!.status === 'NEEDS_RECONFIRM');
  const atHub = trip.nextStop === 0 && trip.progress >= 1;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-[17px]">
            <b>{v?.name}</b> → {drops.map((s) => board.places.find((p) => p.id === s.placeId)?.name).join(', ')}
          </p>
          <p className="num text-[14.5px] text-muted">
            Reserved {trip.reserved} = {trip.core} for shelters + {trip.buffer} spare
          </p>
        </div>
        <Tag tone={atHub ? 'deep' : 'frost'}>{atHub ? 'At the hub' : trip.progress > 0 ? 'Halfway here' : 'On the way here'}</Tag>
      </div>
      {stale && <p className="rounded-xl bg-berry-50 p-3 text-[14px] text-berry-700 ring-1 ring-berry-500/30">Waiting for {board.shelters.find((s) => s.id === stale.shelterId)?.name} to reconfirm before anything is loaded.</p>}
      {needsCall && (
        <div className="rounded-xl bg-marigold-50 p-3.5 ring-1 ring-marigold-300">
          <Checkbox checked={called} onChange={setCalled}>
            <span className="flex items-center gap-1.5">
              <PhoneCall className="size-4" aria-hidden /> I called the receiving contact and they confirmed this bulk load.
            </span>
          </Checkbox>
        </div>
      )}
      <div className="grid items-end gap-3 sm:grid-cols-[minmax(0,220px)_auto]">
        <Stepper label="Counted out" value={count} onChange={setCount} min={trip.core} max={trip.reserved} />
        <Button
          className="justify-self-start"
          icon={Truck}
          disabled={!atHub || (needsCall && !called) || !!stale}
          busy={pending === `checkout:${trip.id}`}
          onClick={() =>
            run(`checkout:${trip.id}`, (a, key) => api.checkout(a, { tripId: trip.id, quantity: count, expectedRouteRevision: trip.routeRevision, bulkContactConfirmed: called }, { idempotencyKey: key }), {
              success: `${count} checked out to ${v?.name}`,
              intent: `checkout:${trip.id}:${count}:${trip.routeRevision}`,
            })
          }
        >
          Check out {count}
        </Button>
      </div>
      {!atHub && <p className="text-[13.5px] text-muted">You can load once {v?.name} arrives. Stock stays reserved on the shelf until then.</p>}
    </div>
  );
}

function CheckinRow({ trip, board }: { trip: Trip; board: Board }) {
  const { run, pending } = useSession();
  const [count, setCount] = useState(trip.custody);
  const v = board.volunteers.find((x) => x.id === trip.volunteerId);
  const arrived = trip.progress >= 1;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="text-[17px]">
          <b>{v?.name}</b> returning with <span className="num font-bold">{trip.custody}</span> unsent
        </p>
        <Tag tone={arrived ? 'deep' : 'frost'}>{arrived ? 'At the hub' : 'On the way back'}</Tag>
      </div>
      <div className="grid items-end gap-3 sm:grid-cols-[minmax(0,220px)_auto]">
        <Stepper label="Counted in" value={count} onChange={setCount} min={0} max={trip.custody} />
        <Button
          className="justify-self-start"
          icon={RotateCcw}
          disabled={!arrived}
          busy={pending === `checkin:${trip.id}`}
          onClick={() => run(`checkin:${trip.id}`, (a, key) => api.checkin(a, { tripId: trip.id, quantity: count }, { idempotencyKey: key }), { success: `${count} back on the shelf`, intent: `checkin:${trip.id}:${count}` })}
        >
          Check in {count}
        </Button>
      </div>
      {count !== trip.custody && <p className="text-[13.5px] text-berry-700">The vehicle should hold {trip.custody}. A different count is rejected so nothing goes missing silently.</p>}
    </div>
  );
}

function ConfirmCall({ requestId }: { requestId: string }) {
  const { run, pending } = useSession();
  return (
    <Button className="mt-3" size="sm" variant="secondary" icon={PhoneCall} busy={pending === `call:${requestId}`} onClick={() => run(`call:${requestId}`, (a, key) => api.confirmBulkContact(a, requestId, { idempotencyKey: key }), { success: 'Recorded: receiving contact confirmed' })}>
      Contact confirmed
    </Button>
  );
}
