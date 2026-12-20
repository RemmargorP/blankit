import { clsx } from 'clsx';
import { motion } from 'motion/react';
import { ArrowRight, Check, Clock3, Coffee, Gift, HandHeart, MapPin, Navigation, PackageCheck, Power, RotateCcw, Route, Truck, Warehouse, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, type Board, type DetourOffer, type JobOffer, type Trip, type TripStop, type Volunteer } from '../api';
import { RouteMap } from '../components/RouteMap';
import { Button, Count, Countdown, Empty, Panel, StatusDot, Stepper, Tag } from '../components/ui';
import { blankets, clock, mmss } from '../lib/format';
import { useNow, useSession } from '../state/session';

export function VolunteerView() {
  const { board, actor } = useSession();
  const job = board?.offers.find((o): o is JobOffer => o.kind === 'job' && o.status === 'PENDING');
  const detour = board?.offers.find((o): o is DetourOffer => o.kind === 'detour' && o.status === 'PENDING');
  // Ring the phone when a job comes in.
  const ringing = job?.id ?? detour?.id;
  useEffect(() => {
    if (ringing) navigator.vibrate?.([300, 150, 300, 150, 300]);
  }, [ringing]);
  if (!board || !actor?.volunteerId) return <div className="h-96 animate-pulse rounded-[var(--radius-quilt)] bg-white/70" />;
  const me = board.volunteers.find((v) => v.id === actor.volunteerId)!;
  const trip = board.trips.find((t) => t.id === me.activeTripId);
  const lastJob = [...board.offers].reverse().find((o) => o.kind === 'job' && o.status !== 'PENDING' && o.status !== 'ACCEPTED');

  const place = (id: string) => board.places.find((p) => p.id === id);
  // A map only when there is somewhere to go: the job on offer, or the stops still ahead.
  const ahead = trip ? trip.stops.slice(trip.nextStop).filter((x) => x.status === 'pending') : [];
  const stops = (
    trip ? (detour ? [...ahead.filter((x) => x.kind !== 'return').map((x) => place(x.placeId)), place(detour.shelterId) ?? place(board.shelters.find((x) => x.id === detour.shelterId)?.placeId ?? ''), place(trip.hubId)] : ahead.map((x) => place(x.placeId))) : job ? [place(job.hubId), place(board.shelters.find((x) => x.id === job.shelterId)?.placeId ?? '')] : []
  ).filter((p) => p !== undefined);

  const driving = !!trip && !!api.advance && trip.progress < 1 && stops.length > 0;

  return (
    <div className={clsx('grid items-start gap-6', stops.length ? 'lg:grid-cols-[minmax(0,460px)_minmax(0,1fr)]' : 'mx-auto max-w-[560px]')}>
      <div className="flex min-w-0 flex-col gap-5">
        {detour && trip && <DetourOfferCard offer={detour} trip={trip} board={board} />}
        {job && <JobOfferCard offer={job} board={board} />}
        <ShiftCard me={me} />
        {trip ? (
          <TripCard trip={trip} board={board} />
        ) : (
          !job && (
            <Empty icon={Navigation} title={me.state === 'cooldown' ? 'Take a break' : me.onShift ? 'Waiting for a job' : 'You’re offline'}>
              {me.state === 'cooldown' ? 'Jobs start again when your rest ends.' : me.onShift ? 'New jobs appear here.' : 'Go online to receive jobs.'}
              {lastJob && <span className="mt-2 block">Last offer: {lastJob.status.toLowerCase()} at {clock(lastJob.resolvedAt ?? lastJob.issuedAt)}.</span>}
            </Empty>
          )
        )}
      </div>

      {stops.length > 0 && (
        <Panel padded={false} className={clsx('overflow-hidden lg:sticky lg:top-4', driving && 'max-lg:order-first')}>
          <h2 className="px-5 pt-4 pb-3 text-[19px] font-bold">Your route</h2>
          {driving && <Drive trip={trip!} to={stops[0].name} />}
          <RouteMap board={board} from={me.position} legFrom={trip?.legFrom} progress={trip?.progress} stops={stops} pending={!!job || !!detour} />
        </Panel>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */

function ShiftCard({ me }: { me: Volunteer }) {
  const { run, pending } = useSession();
  const now = useNow(1000);
  const resting = me.state === 'cooldown' && me.cooldownUntil;
  const busy = !!me.activeTripId || !!me.pendingOfferId;
  return (
    <Panel>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-3 text-[26px] leading-tight font-bold">
            {me.name} <StatusDot online={me.onShift} />
          </h1>
          <p className="mt-1 text-[14.5px] text-muted">
            Carries up to {me.capacity} · {me.tripsToday} trip{me.tripsToday === 1 ? '' : 's'} today
          </p>
        </div>
        {!busy && !resting && (
          <Button variant={me.onShift ? 'secondary' : 'primary'} size="sm" icon={Power} busy={pending === 'setShift'} onClick={() => run('setShift', (a, key) => api.setShift(a, !me.onShift, { idempotencyKey: key }), { success: me.onShift ? 'You’re offline' : 'You’re online' })}>
            {me.onShift ? 'Go offline' : 'Go online'}
          </Button>
        )}
        {resting && (
          <div className="flex items-center gap-2 text-[15px]">
            <Coffee className="size-5 text-frost-500" aria-hidden /> Resting <b className="num text-[20px]">{mmss(me.cooldownUntil! - now)}</b>
            {api.endRest && (
              <Button variant="secondary" size="sm" className="ml-1" busy={pending === 'endRest'} onClick={() => run('endRest', (a) => api.endRest!(a), { success: 'You can get jobs again' })}>
                End rest
              </Button>
            )}
          </div>
        )}
      </div>
    </Panel>
  );
}

/* ------------------------------------------------------------------ */

function JobOfferCard({ offer: o, board }: { offer: JobOffer; board: Board }) {
  const { run, pending, actor } = useSession();
  const shelter = board.shelters.find((s) => s.id === o.shelterId)!;
  const mine = o.ranking.find((c) => c.volunteerId === actor?.volunteerId);
  const others = (o.askedIds ?? []).filter((id) => id !== actor?.volunteerId).map((id) => board.volunteers.find((v) => v.id === id)?.name ?? id);
  return (
    <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}>
      <Panel className="outline-2 outline-offset-0 outline-dashed outline-marigold-400">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="font-display text-[26px] leading-tight font-bold">
              New job: {blankets(o.quantity)} to {shelter.name}
            </p>
            <p className="mt-1 flex items-center gap-1.5 text-[14.5px] font-semibold text-marigold-700">
              <Clock3 className="size-4" aria-hidden /> Accept before the timer runs out
            </p>
            {others.length > 0 && <p className="mt-1 text-[14.5px] text-muted">{others.join(' and ')} got this too. The first to accept gets the job.</p>}
            {o.buffer > 0 && <p className="mt-1 text-[14.5px] text-muted">Plus {o.buffer} spare in case they need a few more. Spares are not promised to anyone.</p>}
          </div>
          <Countdown until={o.expiresAt} total={board.config.jobOfferSeconds * 1000} />
        </div>
        {mine && (
          <div className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1 text-[15px]">
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <Warehouse className="size-4 text-frost-600" aria-hidden />
              <span className="num">{mine.toHub} min</span> to hub
            </span>
            <ArrowRight className="size-4 text-muted" aria-hidden />
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <MapPin className="size-4 text-frost-600" aria-hidden />
              <span className="num">{mine.toShelter} min</span> to shelter
            </span>
            <span className="whitespace-nowrap text-muted">· receives until {clock(board.requests.find((r) => r.id === o.requestId)?.window.end ?? o.expiresAt)}</span>
          </div>
        )}
        <div className="mt-5 grid grid-cols-[1fr_auto] gap-2">
          <Button size="lg" icon={Check} busy={pending === 'accept'} onClick={() => run('accept', (a, key) => api.respond(a, o.id, 'accept', { idempotencyKey: key, expectedVersion: o.version }), { success: 'Accepted. Head to the hub.', intent: `accept:${o.id}` })}>
            Accept
          </Button>
          <Button size="lg" variant="secondary" icon={X} busy={pending === 'decline'} onClick={() => run('decline', (a, key) => api.respond(a, o.id, 'decline', { idempotencyKey: key, expectedVersion: o.version }), { success: others.length ? `Declined. ${others.join(' and ')} can still take it.` : 'Declined. It goes to the next volunteer.', intent: `decline:${o.id}` })}>
            Decline
          </Button>
        </div>
      </Panel>
    </motion.div>
  );
}

/* ------------------------------------------------------------------ */

function DetourOfferCard({ offer: o, trip, board }: { offer: DetourOffer; trip: Trip; board: Board }) {
  const { run, pending } = useSession();
  const shelter = board.shelters.find((s) => s.id === o.shelterId)!;
  const placeName = (id: string) => board.places.find((p) => p.id === id)?.name ?? id;
  const pendingDrops = trip.stops.slice(trip.nextStop).filter((s) => s.kind === 'drop' && s.status === 'pending');
  const lot = board.lots.find((l) => l.id === o.lotId);
  const spare = (lot?.unallocated ?? 0) + o.quantity;
  return (
    <motion.div initial={{ opacity: 0, y: 12, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}>
      <Panel className="outline-2 outline-dashed outline-marigold-400">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="font-display text-[24px] leading-tight font-bold">
              <Gift className="mr-2 inline size-5 align-[-2px] text-marigold-400" aria-hidden />
              Optional stop at {shelter.name}: {o.quantity} of your spare
            </p>
          </div>
          <Countdown until={o.expiresAt} total={board.config.detourOfferSeconds * 1000} />
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <div className="rounded-2xl bg-marigold-50 p-3.5 ring-1 ring-marigold-300">
            <p className="text-[13px] font-semibold text-marigold-700">Via {shelter.name}</p>
            <p className="num mt-1 text-[28px] leading-none font-bold">{o.viaMinutes} min</p>
            <p className="num mt-1 text-[14px] font-bold text-marigold-700">+{o.detourMinutes} min extra</p>
            <p className="mt-1.5 text-[13px] leading-snug text-muted">{[...pendingDrops.map((s) => placeName(s.placeId)), shelter.name, 'hub'].join(' → ')}</p>
          </div>
          <div className="rounded-2xl bg-frost-50 p-3.5 ring-1 ring-frost-200">
            <p className="text-[13px] font-semibold text-muted">Or return as planned</p>
            <p className="num mt-1 text-[28px] leading-none font-bold">{o.baselineMinutes} min</p>
            <p className="num mt-1 text-[14px] font-bold text-muted">return {spare} to hub</p>
            <p className="mt-1.5 text-[13px] leading-snug text-muted">{[...pendingDrops.map((s) => placeName(s.placeId)), 'hub'].join(' → ')}</p>
          </div>
        </div>
        <p className="mt-3 text-[14px] text-muted">Keep driving while you decide. If you accept, {spare - o.quantity} still go back to the hub.</p>
        <div className="mt-4 grid gap-2 sm:grid-cols-[1fr_auto]">
          <Button size="lg" variant="warm" icon={Route} busy={pending === 'acceptDetour'} onClick={() => run('acceptDetour', (a, key) => api.respond(a, o.id, 'accept', { idempotencyKey: key, expectedVersion: o.version }), { success: `${shelter.name} added to your route`, intent: `accept:${o.id}` })}>
            Add the stop
          </Button>
          <Button size="lg" variant="secondary" busy={pending === 'declineDetour'} onClick={() => run('declineDetour', (a, key) => api.respond(a, o.id, 'decline', { idempotencyKey: key, expectedVersion: o.version }), { success: 'No detour. Spare goes back to the hub.', intent: `decline:${o.id}` })}>
            Return to hub
          </Button>
        </div>
      </Panel>
    </motion.div>
  );
}

/* ------------------------------------------------------------------ */

function TripCard({ trip, board }: { trip: Trip; board: Board }) {
  const { run, pending, notify } = useSession();
  const placeName = (id: string) => board.places.find((p) => p.id === id)?.name ?? id;
  const next = trip.stops[trip.nextStop];
  const seenRev = useRef(trip.routeRevision);
  const [accepted, setAccepted] = useState(next?.allocated ?? 0);

  useEffect(() => {
    if (trip.routeRevision !== seenRev.current) {
      notify({ tone: 'info', title: 'Your route changed', body: 'Check the stops below before confirming anything.' });
      seenRev.current = trip.routeRevision;
    }
  }, [trip.routeRevision, notify]);
  useEffect(() => setAccepted(next?.allocated ?? 0), [next?.id, next?.allocated]);

  const lot = board.lots.find((l) => l.id === trip.surplusLotId);
  const arrived = trip.progress >= 1;
  // A detour handover is all or nothing there: the trip can't be checked in until the whole amount is delivered.
  const exact = api.mode === 'aws' && !!next?.addedByDetour;
  const promised = trip.stops.filter((s) => s.kind === 'drop' && s.status === 'pending').reduce((n, s) => n + s.allocated, 0);

  return (
    <Panel title="Current trip">
      <div className="flex flex-wrap gap-x-8 gap-y-3">
        <Count n={trip.status === 'RESERVED' ? (api.mode === 'aws' ? trip.core : trip.reserved) : trip.custody} label={trip.status === 'RESERVED' ? 'to pick up' : 'carrying now'} size="lg" tone="deep" />
        <Count n={promised} label="promised to shelters" size="lg" />
        <Count n={trip.status === 'RESERVED' ? (api.mode === 'aws' ? 0 : trip.buffer) : Math.max(0, trip.custody - promised)} label="spare · back to hub" size="lg" tone="muted" />
      </div>
      {lot && lot.held > 0 && <p className="mt-3 text-[14px] text-marigold-700">{lot.held} spare held for an optional stop while you decide.</p>}

      <ol className="mt-6 flex flex-col">
        {trip.stops.map((s, i) => (
          <StopRow key={s.id} stop={s} name={placeName(s.placeId)} isNext={i === trip.nextStop} isLast={i === trip.stops.length - 1} trip={trip} />
        ))}
      </ol>

      {next && arrived && (
        <div className="mt-4 rounded-2xl bg-frost-50 p-4">
          {next.kind === 'pickup' ? (
            <p className="flex items-start gap-2 text-[15px]">
              <Warehouse className="mt-0.5 size-5 shrink-0 text-frost-600" aria-hidden />
              <span>
                You’re at the hub. They count <b className="num">{api.mode === 'aws' ? trip.core : trip.reserved}</b> out to you.
              </span>
            </p>
          ) : next.kind === 'collect' ? (
            <div className="flex flex-col gap-3">
              <p className="text-[15px]">
                <b>{placeName(next.placeId)}</b> is giving {blankets(next.allocated)} for {placeName(trip.stops.find((s) => s.kind === 'drop')?.placeId ?? '')}.
              </p>
              <div className="grid items-end gap-3 sm:grid-cols-[1fr_auto]">
                <Stepper label="Collected" value={accepted} onChange={setAccepted} min={0} max={next.allocated} />
                <Button icon={PackageCheck} busy={pending === 'collect'} onClick={() => run('collect', (a, key) => api.collectHelp!(a, { tripId: trip.id, helpId: next.helpId!, quantity: accepted }, { idempotencyKey: key }), { success: accepted ? `${accepted} collected` : 'Stop skipped', intent: `collect:${next.id}:${accepted}` })}>
                  {accepted ? 'Confirm' : 'They have none'}
                </Button>
              </div>
            </div>
          ) : next.kind === 'drop' ? (
            <div className="flex flex-col gap-3">
              <p className="text-[15px]">
                At <b>{placeName(next.placeId)}</b>. Count what they actually take.
              </p>
              <div className="grid items-end gap-3 sm:grid-cols-[1fr_auto]">
                <Stepper label={`Accepted by ${placeName(next.placeId)}`} value={accepted} onChange={setAccepted} min={exact ? next.allocated : api.mode === 'aws' ? 1 : 0} max={Math.min(next.allocated, trip.custody)} />
                <Button
                  icon={PackageCheck}
                  busy={pending === 'drop'}
                  onClick={() =>
                    run('drop', (a, key) => api.confirmDropoff(a, { tripId: trip.id, stopId: next.id, accepted, routeRevision: trip.routeRevision }, { idempotencyKey: key }), {
                      success: `${accepted} handed over at ${placeName(next.placeId)}`,
                      intent: `drop:${next.id}:${accepted}:${trip.routeRevision}`,
                    })
                  }
                >
                  Confirm drop-off
                </Button>
              </div>
              {exact && <p className="text-[13.5px] text-muted">An added stop is handed over in full: {next.allocated}.</p>}
              {accepted < next.allocated && <p className="text-[13.5px] text-muted">{next.allocated - accepted} they don’t take stay with you and go back to the hub.</p>}
            </div>
          ) : (
            <p className="flex items-start gap-2 text-[15px]">
              <RotateCcw className="mt-0.5 size-5 shrink-0 text-frost-600" aria-hidden />
              <span>
                Back at the hub. Hand <b className="num">{trip.custody}</b> to the desk to check in.
              </span>
            </p>
          )}
        </div>
      )}
    </Panel>
  );
}

/** Simulated driving, next to the map so the dot can be followed. */
function Drive({ trip, to }: { trip: Trip; to: string }) {
  const { run, pending } = useSession();
  const halfway = trip.progress >= 0.5;
  return (
    <div className="flex items-center justify-between gap-3 px-5 pb-4">
      <p className="text-[15px]">
        {halfway ? 'Nearly at' : 'Next'}: <b>{to}</b>
        {!!trip.etaMinutes && <span className="text-muted"> · {trip.etaMinutes} min</span>}
      </p>
      <Button icon={Navigation} busy={pending === 'advance'} onClick={() => run('advance', (a, key) => api.advance!(a, trip.id, { idempotencyKey: key }), { intent: `advance:${trip.id}:${trip.nextStop}:${halfway}` })}>
        {halfway ? 'Arrive' : 'Drive'}
      </Button>
    </div>
  );
}

function StopRow({ stop: s, name, isNext, isLast, trip }: { stop: TripStop; name: string; isNext: boolean; isLast: boolean; trip: Trip }) {
  const icon = s.kind === 'pickup' ? Warehouse : s.kind === 'collect' ? HandHeart : s.kind === 'return' ? RotateCcw : MapPin;
  const I = icon;
  const verb = s.kind === 'pickup' ? 'Pick up' : s.kind === 'collect' ? 'Collect' : s.kind === 'return' ? 'Return' : 'Drop';
  const done = s.status === 'done';
  const skipped = s.status === 'skipped';
  return (
    <li className="relative flex gap-3.5 pb-5 last:pb-0">
      {!isLast && (
        <span aria-hidden className="absolute top-9 bottom-1 left-[17px] w-[3px]" style={{ backgroundImage: `linear-gradient(180deg, ${done ? 'var(--color-frost-700)' : 'var(--color-frost-300)'} 0 55%, transparent 55% 100%)`, backgroundSize: '3px 10px' }} />
      )}
      <span className={clsx('relative grid size-9 shrink-0 place-items-center rounded-full', done ? 'bg-frost-700 text-white' : skipped ? 'bg-white text-muted border-2 border-dashed border-frost-200' : isNext ? 'bg-white text-frost-800 ring-[3px] ring-marigold-400' : 'bg-white text-frost-700 ring-2 ring-frost-300')}>
        {done ? <Check className="size-4.5" aria-hidden /> : <I className="size-4.5" aria-hidden />}
      </span>
      <div className={clsx('min-w-0 flex-1 pt-1', skipped && 'opacity-60')}>
        <p className="flex flex-wrap items-baseline gap-x-2">
          <b className={clsx(skipped && 'line-through')}>
            {verb} · {name}
          </b>
          {s.addedByDetour && <Tag tone="marigold">Added stop</Tag>}
          {isNext && !done && <Tag tone="frost">{trip.progress >= 1 ? 'You’re here' : trip.etaMinutes ? `${trip.etaMinutes} min` : 'Next'}</Tag>}
        </p>
        <p className="num text-[14.5px] text-muted">
          {done ? `${s.actual ?? s.allocated} ${s.kind === 'pickup' ? 'loaded' : s.kind === 'collect' ? 'collected' : s.kind === 'return' ? 'checked in' : 'accepted'}` : skipped ? 'Skipped · nothing to do here' : s.kind === 'return' && s.allocated === 0 ? 'Nothing to hand back unless plans change' : `${s.allocated} ${s.kind === 'pickup' ? 'to load' : s.kind === 'collect' ? 'to collect' : s.kind === 'return' ? 'to hand back' : 'to deliver'}`}
        </p>
      </div>
      {s.kind === 'drop' && !done && !skipped && <Truck className="mt-2 size-4 text-frost-300" aria-hidden />}
    </li>
  );
}
