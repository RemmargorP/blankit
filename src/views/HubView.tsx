import { clsx } from 'clsx';
import { Check, CircleAlert, HandHeart, Inbox, PackagePlus, PhoneCall, RotateCcw, TriangleAlert, Truck } from 'lucide-react';
import { useState } from 'react';
import { api, type BlanketRequest, type Board, type JobOffer, type Shelf, type StockAsk, type Trip } from '../api';
import { Deadline, RequestTag } from '../components/bits';
import { isLow, StockBar } from '../components/StockBar';
import { Button, Checkbox, Empty, Panel, Stepper, Stitch, Tag } from '../components/ui';
import { blankets, clock } from '../lib/format';
import { useSession } from '../state/session';

const OPEN: BlanketRequest['status'][] = ['QUEUED', 'MATCHING', 'ASSIGNED', 'IN_TRANSIT', 'NEEDS_RECONFIRM', 'DRAFT'];

export function HubView() {
  const { board, actor } = useSession();
  if (!board) return <div className="h-96 animate-pulse rounded-[var(--radius-quilt)] bg-white/70" />;

  const own = actor?.hubId ?? board.hub.id;
  const servingHub = (r: BlanketRequest) => board.shelters.find((s) => s.id === r.shelterId)?.hubId ?? own;
  // The main hub sees every open request; the others only see their own shelters.
  const open = board.requests
    .filter((r) => OPEN.includes(r.status) && (actor?.main || servingHub(r) === own || tripFor(board, r)?.hubId === own))
    .sort((a, b) => Number(servingHub(b) === own) - Number(servingHub(a) === own) || a.createdAt - b.createdAt);
  const asks = actor?.main ? board.asks.filter((a) => a.hubId !== own) : [];
  const returning = board.trips.filter((t) => t.hubId === own && (t.status === 'RETURNING' || t.status === 'LOADED') && t.stops[t.nextStop]?.kind === 'return');

  return (
    <div className="mx-auto flex max-w-[880px] flex-col gap-6">
      <h1 className="text-[28px] leading-tight font-bold">{actor?.name}</h1>
      <Stock board={board} own={own} />
      {asks.length > 0 && (
        <Panel title="Hubs running low">
          {asks.map((a, i) => (
            <div key={a.id}>
              {i > 0 && <Stitch className="my-4" />}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-[16px]">
                  <b>{board.shelves.find((h) => h.hubId === a.hubId)?.name}</b> needs {blankets(a.quantity)}
                </p>
                <HubAsk ask={a} board={board} />
              </div>
            </div>
          ))}
        </Panel>
      )}

      <Panel title="Open requests" action={<span className="num text-[15px] font-bold text-muted">{open.length}</span>}>
        {open.length === 0 ? (
          <Empty icon={Inbox} title="No open requests">
            New requests from shelters appear here.
          </Empty>
        ) : (
          <ul className="flex flex-col">
            {open.map((r, i) => (
              <li key={r.id}>
                {i > 0 && <Stitch className="my-5" />}
                <OpenRequest r={r} board={board} own={own} hubId={servingHub(r)} />
              </li>
            ))}
          </ul>
        )}
      </Panel>

      {returning.length > 0 && (
        <Panel title="Coming back">
          {returning.map((t, i) => (
            <div key={`${t.id}:${t.custody}`}>
              {i > 0 && <Stitch className="my-5" />}
              <CheckIn trip={t} board={board} />
            </div>
          ))}
        </Panel>
      )}
    </div>
  );
}

const tripFor = (board: Board, r: BlanketRequest) => [...board.trips].reverse().find((t) => t.status !== 'COMPLETED' && t.status !== 'CANCELLED' && t.stops.some((s) => s.requestId === r.id));
const arrival = (board: Board, t: Trip) => (t.progress >= 1 ? undefined : t.etaMinutes !== undefined ? `${clock(board.serverTime + t.etaMinutes * 60_000)} (${t.etaMinutes} min)` : 'on the way');

function Stock({ board, own }: { board: Board; own: string }) {
  const shelf = board.shelves.find((h) => h.hubId === own);
  if (!shelf) return null;
  return (
    <div className="flex flex-col gap-4">
      <Panel title="In stock">
        <StockBar shelf={shelf} />
        {api.askForStock && <Refill key={shelf.max - shelf.stock} shelf={shelf} board={board} />}
        {!board.invariant.ok && (
          <p className="mt-4 flex items-center gap-2 rounded-xl bg-berry-50 p-3 text-[14px] text-berry-700 ring-1 ring-berry-500/30">
            <CircleAlert className="size-5 shrink-0" aria-hidden /> The counts don’t add up. Check the latest trips.
          </p>
        )}
      </Panel>
      <dl className="grid grid-cols-2 gap-4">
        {[
          { label: 'In transit', n: shelf.inTransit, tone: 'text-frost-700' },
          { label: 'Delivered', n: shelf.delivered, tone: 'text-pine-700' },
        ].map((c) => (
          <Panel key={c.label} as="div" className="flex flex-col-reverse">
            <dt className="mt-1.5 text-[14.5px] text-muted">{c.label}</dt>
            <dd className={clsx('num text-[38px] leading-none font-bold', c.tone)}>{c.n}</dd>
          </Panel>
        ))}
      </dl>
    </div>
  );
}

/** Asking for more: delivery hubs ask the main hub, the main hub asks donors. */
function Refill({ shelf, board }: { shelf: Shelf; board: Board }) {
  const { run, pending } = useSession();
  const space = shelf.max - shelf.stock;
  const [count, setCount] = useState(space);
  const [open, setOpen] = useState(isLow(shelf));
  const ask = board.asks.find((a) => a.hubId === shelf.hubId);
  if (ask)
    return (
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-frost-50 p-3.5">
        <p className="text-[15px]">
          <b>{blankets(ask.quantity)}</b> asked for. {shelf.main ? 'Waiting for donors.' : 'Waiting for the main hub.'}
        </p>
        {shelf.main && (
          <Button size="sm" icon={Check} busy={pending === `ask:${ask.id}`} onClick={() => run(`ask:${ask.id}`, (a) => api.answerAsk!(a, ask, 'approve'), { success: `${ask.quantity} added to stock` })}>
            They’ve arrived
          </Button>
        )}
      </div>
    );
  if (space <= 0) return null;
  if (!open)
    return (
      <Button className="mt-4" size="sm" variant="secondary" icon={PackagePlus} onClick={() => setOpen(true)}>
        Ask for blankets
      </Button>
    );
  return (
    <div className="mt-4 grid items-end gap-3 rounded-2xl bg-frost-50 p-4 sm:grid-cols-[minmax(0,220px)_auto]">
      <Stepper label={shelf.main ? 'Ask donors for' : 'Ask the main hub for'} value={count} onChange={setCount} min={1} max={space} />
      <Button className="justify-self-start" icon={PackagePlus} busy={pending === 'askForStock'} onClick={() => run('askForStock', (a, key) => api.askForStock!(a, count, { idempotencyKey: key }), { success: `Asked for ${count}`, intent: `askStock:${shelf.hubId}:${count}` })}>
        Ask for {count}
      </Button>
    </div>
  );
}

/** Main hub only: delivery hubs that are running low. */
export function HubAsk({ ask, board, size }: { ask: StockAsk; board: Board; size?: 'sm' }) {
  const { run, pending } = useSession();
  const name = board.shelves.find((h) => h.hubId === ask.hubId)?.name;
  return (
    <div className="flex flex-wrap gap-2">
      <Button size={size} icon={Truck} busy={pending === `ask:${ask.id}`} onClick={() => run(`ask:${ask.id}`, (a) => api.answerAsk!(a, ask, 'approve'), { success: `${ask.quantity} sent to ${name}` })}>
        Send {ask.quantity}
      </Button>
      <Button size={size} variant="secondary" busy={pending === `no:${ask.id}`} onClick={() => run(`no:${ask.id}`, (a) => api.answerAsk!(a, ask, 'decline'), { success: 'Declined' })}>
        Not now
      </Button>
    </div>
  );
}

function OpenRequest({ r, board, own, hubId }: { r: BlanketRequest; board: Board; own: string; hubId: string }) {
  const trip = tripFor(board, r);
  const who = board.volunteers.find((v) => v.id === trip?.volunteerId);
  const offer = board.offers.find((o): o is JobOffer => o.kind === 'job' && o.status === 'PENDING' && o.requestId === r.id);
  const asked = (offer?.askedIds ?? [offer?.volunteerId]).map((id) => board.volunteers.find((v) => v.id === id)?.name).join(' or ');
  const shelter = board.shelters.find((s) => s.id === r.shelterId)?.name;
  const free = board.network?.find((h) => h.hubId === hubId)?.free ?? board.inventory.free;
  const eta = trip && arrival(board, trip);
  const ourTrip = trip && trip.hubId === own;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-[18px] font-bold">
            {shelter} <span className="font-normal text-muted">· {blankets(r.quantity)}</span>
          </p>
          <p className="text-[14px] text-muted">
            Needed by {clock(r.window.end)}
            {hubId !== own && ` · handled by ${board.places.find((p) => p.id === hubId)?.name}`}
          </p>
        </div>
        <span className="flex flex-wrap gap-2">
          {r.urgent && <Tag tone="berry" icon={TriangleAlert}>Urgent</Tag>}
          {r.restockFor && <Tag tone="frost" icon={HandHeart}>Restock, goes first</Tag>}
          <RequestTag r={r} />
        </span>
      </div>

      {offer && (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[15px]">
          Waiting for <b>{asked}</b> to accept <Deadline until={offer.expiresAt} label="left" />
        </p>
      )}
      {r.needsDispatch && <Approve r={r} />}
      {r.status === 'QUEUED' && !r.needsDispatch && <p className="text-[15px] text-muted">{free < r.quantity - r.delivered ? `Not enough stock: ${free} free, ${r.quantity - r.delivered} needed.` : 'No volunteer is free yet. This keeps trying.'}</p>}

      {trip && who && (
        <p className="flex flex-wrap items-center gap-x-2 text-[15px]">
          <Truck className="size-[18px] text-frost-600" aria-hidden />
          <b>{who.name}</b>
          <span className="text-muted">
            {trip.status === 'RESERVED' ? (eta ? `arrives here at ${eta}` : 'is at the hub') : r.status === 'IN_TRANSIT' ? (eta ? `arrives at ${board.places.find((p) => p.id === trip.stops[trip.nextStop]?.placeId)?.name} at ${eta}` : `is at ${board.places.find((p) => p.id === trip.stops[trip.nextStop]?.placeId)?.name}`) : ''}
          </span>
        </p>
      )}
      {trip?.status === 'RESERVED' && r.quantity - r.delivered > trip.core && (
        <p className="text-[14px] text-marigold-700">
          {who?.name} takes {trip.core} of {r.quantity - r.delivered}. {shelter} needs a new request for the rest.
        </p>
      )}
      {ourTrip && trip.status === 'RESERVED' && <PickUp key={`${trip.id}:${trip.core}`} trip={trip} r={r} name={who?.name ?? 'the volunteer'} shelter={shelter ?? 'the shelter'} />}
    </div>
  );
}

/** Nobody is asked to drive until the hub says yes. */
export function Approve({ r, size }: { r: BlanketRequest; size?: 'sm' }) {
  const { run, pending } = useSession();
  return (
    <Button className="justify-self-start self-start" size={size} icon={Check} busy={pending === `approve:${r.id}`} onClick={() => run(`approve:${r.id}`, (a) => api.startDispatch!(a, r.id), { success: 'Approved. Finding a driver.' })}>
      Approve
    </Button>
  );
}

/** The hub's decision: how many leave with this volunteer. */
function PickUp({ trip, r, name, shelter }: { trip: Trip; r: BlanketRequest; name: string; shelter: string }) {
  const { run, pending } = useSession();
  const aws = api.mode === 'aws';
  const [count, setCount] = useState(aws ? trip.core : trip.reserved);
  const [called, setCalled] = useState(false);
  const needsCall = r.bulk && !r.bulkContactConfirmed;
  const stale = r.status === 'NEEDS_RECONFIRM';
  const here = aws || trip.progress >= 1;

  return (
    <div className="flex flex-col gap-3 rounded-2xl bg-frost-50 p-4">
      {stale && <p className="text-[14px] text-berry-700">{shelter} has to confirm again before anything is loaded.</p>}
      {needsCall && aws && <p className="text-[14px] text-marigold-700">A load of 100 or more needs a phone call. Waiting for {shelter} to record it.</p>}
      {needsCall && !aws && (
        <Checkbox checked={called} onChange={setCalled}>
          <span className="flex items-center gap-1.5">
            <PhoneCall className="size-4" aria-hidden /> I called {shelter} and they confirmed this load.
          </span>
        </Checkbox>
      )}
      <div className="grid items-end gap-3 sm:grid-cols-[minmax(0,220px)_auto]">
        <Stepper label="Blankets to hand over" value={count} onChange={setCount} min={trip.core} max={trip.core + trip.buffer} />
        <Button
          className="justify-self-start"
          icon={Truck}
          disabled={!here || stale || (needsCall && (aws || !called))}
          busy={pending === `checkout:${trip.id}`}
          onClick={() =>
            run(`checkout:${trip.id}`, (a, key) => api.checkout(a, { tripId: trip.id, quantity: count, expectedRouteRevision: trip.routeRevision, bulkContactConfirmed: called }, { idempotencyKey: key }), {
              success: `${count} handed to ${name}`,
              intent: `checkout:${trip.id}:${count}:${trip.routeRevision}`,
            })
          }
        >
          Approve pick-up
        </Button>
      </div>
      {trip.buffer > 0 && <p className="text-[13.5px] text-muted">Up to {trip.buffer} extra allowed.</p>}
    </div>
  );
}

function CheckIn({ trip, board }: { trip: Trip; board: Board }) {
  const { run, pending } = useSession();
  const [count, setCount] = useState(trip.custody);
  const name = board.volunteers.find((v) => v.id === trip.volunteerId)?.name;
  const eta = arrival(board, trip);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="text-[16px]">
          <b>{name}</b> with {blankets(trip.custody)}
        </p>
        <Tag tone={eta ? 'frost' : 'deep'}>{eta ? `Arrives ${eta}` : 'At the hub'}</Tag>
      </div>
      <div className="grid items-end gap-3 sm:grid-cols-[minmax(0,220px)_auto]">
        <Stepper label="Blankets returned" value={count} onChange={setCount} min={0} max={trip.custody} />
        <Button
          className="justify-self-start"
          icon={RotateCcw}
          disabled={api.mode === 'mock' && trip.progress < 1}
          busy={pending === `checkin:${trip.id}`}
          onClick={() => run(`checkin:${trip.id}`, (a, key) => api.checkin(a, { tripId: trip.id, quantity: count }, { idempotencyKey: key }), { success: `${count} back in stock`, intent: `checkin:${trip.id}:${count}` })}
        >
          Add back to stock
        </Button>
      </div>
      {count !== trip.custody && <p className="text-[13.5px] text-berry-700">{name} should have {trip.custody}. A different count won’t be accepted.</p>}
    </div>
  );
}
