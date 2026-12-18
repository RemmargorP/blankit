import { clsx } from 'clsx';
import { useMemo } from 'react';
import type { Board, DetourOffer, JobOffer, Point, Trip, Volunteer } from '../api/types';
import { LAYERS, MAP_H, MAP_W } from '../map/bhopal.generated';
import { useSession } from '../state/session';

interface Props {
  board: Board;
  /** Only draw these trips/volunteers (volunteer view). Default: everything. */
  focusVolunteerId?: string;
  className?: string;
  /** viewBox crop [x, y, w, h] in map units. */
  view?: [number, number, number, number];
  showLegend?: boolean;
}

const DEFAULT_VIEW: [number, number, number, number] = [180, 150, 800, 500];

const ringFor: Record<Volunteer['state'], { fill: string; ring?: string; dash?: string }> = {
  available: { fill: '#3e8fd6' },
  offered: { fill: '#3e8fd6', ring: '#f2a93b', dash: '3 4' },
  on_trip: { fill: '#174c86', ring: '#174c86' },
  cooldown: { fill: '#ffffff', ring: '#6bb8ee', dash: '2 3' },
  off_shift: { fill: '#cfe8f9' },
};

const pts = (p: Point[]) => p.map((q, i) => `${i ? 'L' : 'M'}${q.x.toFixed(1)} ${q.y.toFixed(1)}`).join(' ');

export function QuiltMap({ board, focusVolunteerId, className, view = DEFAULT_VIEW, showLegend = true }: Props) {
  const { selection, select } = useSession();
  const placeById = useMemo(() => Object.fromEntries(board.places.map((p) => [p.id, p])), [board.places]);
  const hub = board.hub;

  const trips = board.trips.filter((t) => t.status !== 'COMPLETED' && t.status !== 'CANCELLED' && (!focusVolunteerId || t.volunteerId === focusVolunteerId));
  const jobOffers = board.offers.filter((o): o is JobOffer => o.kind === 'job' && o.status === 'PENDING' && (!focusVolunteerId || o.volunteerId === focusVolunteerId));
  const detours = board.offers.filter((o): o is DetourOffer => o.kind === 'detour' && o.status === 'PENDING' && (!focusVolunteerId || o.volunteerId === focusVolunteerId));
  const vols = board.volunteers;

  const routeFor = (t: Trip): Point[] => {
    const pending = t.stops.slice(t.nextStop).filter((s) => s.status === 'pending');
    return [t.position, ...pending.map((s) => placeById[s.placeId])];
  };

  const sel = selection.volunteerId;

  return (
    <div>
    <div className={clsx('relative overflow-hidden', className)}>
      <svg viewBox={view.join(' ')} preserveAspectRatio="xMidYMid slice" className="block h-full w-full" role="img" aria-label="Map of central Bhopal with hub, shelters, volunteers and routes. Positions are simulated.">
        <defs>
          <pattern id="snowgrain" width="9" height="9" patternUnits="userSpaceOnUse">
            <circle cx="2" cy="2" r="0.6" fill="#dcecf8" />
          </pattern>
        </defs>
        <rect x={0} y={0} width={MAP_W} height={MAP_H} fill="#edf5fb" />
        <rect x={0} y={0} width={MAP_W} height={MAP_H} fill="url(#snowgrain)" />
        <path d={LAYERS.green} fill="#e3efee" stroke="#d3e5e3" strokeWidth={0.6} />
        <path d={LAYERS.water} fill="#b9dcf4" stroke="#9fcdee" strokeWidth={0.8} fillRule="evenodd" />
        <path d={LAYERS.local} fill="none" stroke="#ffffff" strokeWidth={1.3} strokeLinecap="round" strokeLinejoin="round" opacity={0.95} />
        <path d={LAYERS.minor} fill="none" stroke="#d6e8f6" strokeWidth={4.2} strokeLinecap="round" strokeLinejoin="round" />
        <path d={LAYERS.minor} fill="none" stroke="#ffffff" strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round" />
        <path d={LAYERS.major} fill="none" stroke="#bcdaf1" strokeWidth={6.4} strokeLinecap="round" strokeLinejoin="round" />
        <path d={LAYERS.major} fill="none" stroke="#ffffff" strokeWidth={4.2} strokeLinecap="round" strokeLinejoin="round" />
        <path d={LAYERS.rail} fill="none" stroke="#9db8cf" strokeWidth={1.4} strokeDasharray="5 3" />

        {/* Pending job offers: loose basting stitch, marigold, volunteer → hub → shelter. */}
        {jobOffers.map((o) => {
          const v = vols.find((x) => x.id === o.volunteerId);
          const sh = board.shelters.find((s) => s.id === o.shelterId);
          if (!v || !sh) return null;
          return <path key={o.id} d={pts([v.position, hub, placeById[sh.placeId]])} fill="none" stroke="#f2a93b" strokeWidth={3} strokeDasharray="2 9" strokeLinecap="round" strokeLinejoin="round" />;
        })}

        {/* Active trips: running stitch. Committed seams are solid-dashed deep blue. */}
        {trips.map((t) => {
          const route = routeFor(t);
          const dim = sel && sel !== t.volunteerId;
          return (
            <g key={t.id} opacity={dim ? 0.35 : 1}>
              <path d={pts(route)} fill="none" stroke="#ffffff" strokeWidth={7} strokeLinecap="round" strokeLinejoin="round" opacity={0.85} />
              <path d={pts(route)} fill="none" stroke={t.status === 'RESERVED' ? '#3e8fd6' : '#174c86'} strokeWidth={3.2} strokeDasharray="9 7" strokeLinecap="round" strokeLinejoin="round" className="stitch-run" />
            </g>
          );
        })}

        {/* Pending detours: basting from current position to B. */}
        {detours.map((o) => {
          const t = board.trips.find((x) => x.id === o.tripId);
          const sh = board.shelters.find((s) => s.id === o.shelterId);
          if (!t || !sh) return null;
          const pending = t.stops.slice(t.nextStop).filter((s) => s.status === 'pending' && s.kind === 'drop').map((s) => placeById[s.placeId]);
          return <path key={o.id} d={pts([t.position, ...pending, placeById[sh.placeId], hub])} fill="none" stroke="#f2a93b" strokeWidth={3} strokeDasharray="2 9" strokeLinecap="round" strokeLinejoin="round" />;
        })}

        {/* Hub */}
        <g transform={`translate(${hub.x} ${hub.y})`}>
          <rect x={-15} y={-15} width={30} height={30} rx={9} fill="#1d5fa6" stroke="#fff" strokeWidth={3} />
          <path d="M-7 2 L0 -5 L7 2 M-5 0 V7 H5 V0" fill="none" stroke="#fff" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
          <MapLabel x={0} y={30} text={hub.name} strong />
        </g>

        {/* Shelters */}
        {board.places
          .filter((p) => p.kind === 'shelter')
          .map((p) => (
            <g key={p.id} transform={`translate(${p.x} ${p.y})`}>
              <circle r={12} fill="#fff" stroke="#1d5fa6" strokeWidth={3.5} />
              <circle r={4} fill="#1d5fa6" />
              <MapLabel x={0} y={28} text={p.name} strong />
            </g>
          ))}

        {/* Volunteers */}
        {vols
          .filter((v) => !focusVolunteerId || v.id === focusVolunteerId)
          .map((v) => {
            const r = ringFor[v.state];
            const t = trips.find((x) => x.volunteerId === v.id);
            const pos = t ? t.position : v.position;
            const isSel = sel === v.id;
            return (
              <g
                key={v.id}
                transform={`translate(${pos.x} ${pos.y})`}
                style={{ transition: 'transform 900ms var(--ease-out-expo)', cursor: 'pointer' }}
                onClick={() => select({ volunteerId: isSel ? undefined : v.id })}
                role="button"
                aria-label={`${v.name}, ${v.state.replace('_', ' ')}`}
              >
                {isSel && <circle r={22} fill="#6bb8ee" opacity={0.25} />}
                {r.ring && <circle r={14} fill="none" stroke={r.ring} strokeWidth={3} strokeDasharray={r.dash} />}
                <circle r={8.5} fill={r.fill} stroke={v.state === 'cooldown' ? '#6bb8ee' : '#fff'} strokeWidth={2.5} />
                <MapLabel x={0} y={-20} text={v.name} />
              </g>
            );
          })}
      </svg>

      <div className="pointer-events-none absolute right-2 bottom-1.5 rounded bg-white/80 px-1.5 text-[11px] text-muted">© OpenStreetMap contributors</div>
    </div>
      {showLegend && (
        <div className="flex flex-wrap gap-x-5 gap-y-1.5 px-5 py-3 text-[13px] font-semibold text-muted">
          <LegendDot fill="#3e8fd6" label="Free" />
          <LegendDot fill="#3e8fd6" ring="#f2a93b" dash label="Offer out" />
          <LegendDot fill="#174c86" ring="#174c86" label="On trip" />
          <LegendDot fill="#fff" ring="#6bb8ee" dash label="Resting" />
          <span className="inline-flex items-center gap-1.5">
            <svg width="26" height="6" aria-hidden>
              <path d="M1 3H25" stroke="#174c86" strokeWidth="3" strokeDasharray="6 4" strokeLinecap="round" />
            </svg>
            Route
          </span>
          <span className="inline-flex items-center gap-1.5">
            <svg width="26" height="6" aria-hidden>
              <path d="M1 3H25" stroke="#f2a93b" strokeWidth="3" strokeDasharray="1.5 5" strokeLinecap="round" />
            </svg>
            Held, not committed
          </span>
        </div>
      )}
    </div>
  );
}

function MapLabel({ x, y, text, strong }: { x: number; y: number; text: string; strong?: boolean }) {
  return (
    <text x={x} y={y} textAnchor="middle" fontSize={strong ? 13 : 12} fontWeight={700} fill="#123a63" stroke="#fff" strokeWidth={4} paintOrder="stroke" style={{ fontFamily: 'var(--font-ui)' }}>
      {text}
    </text>
  );
}

function LegendDot({ fill, ring, dash, label }: { fill: string; ring?: string; dash?: boolean; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <svg width="18" height="18" viewBox="-9 -9 18 18" aria-hidden>
        {ring && <circle r={7.5} fill="none" stroke={ring} strokeWidth={2} strokeDasharray={dash ? '2 2.5' : undefined} />}
        <circle r={4.5} fill={fill} stroke={fill === '#fff' ? '#6bb8ee' : '#fff'} strokeWidth={1.5} />
      </svg>
      {label}
    </span>
  );
}
