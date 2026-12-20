import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useEffect, useRef, useState } from 'react';
import type { Board, Place, Point } from '../api/types';
import { useGlide } from '../lib/glide';
import { unproject } from '../map/regions';
import { along, loadRoads, shortest, type LatLon, type Route } from '../map/roads';

const icon = (kind: 'hub' | 'shelter' | 'you', label: string) => {
  const text = document.createElement('span');
  text.textContent = label;
  return L.divIcon({ className: '', iconSize: [0, 0], html: `<span class="route-pin route-pin-${kind}"></span><span class="route-pin-label">${text.innerHTML}</span>` });
};

/** Street map of one volunteer's job: where they are, and the roads to each stop still ahead. */
export function RouteMap({ board, from, legFrom, progress = 0, stops, pending }: { board: Board; from: Point; /** Where the current leg started, if the trip is under way. */ legFrom?: Point; progress?: number; stops: Place[]; /** Offer not accepted yet: draw the route dashed. */ pending?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const [legs, setLegs] = useState<{ key: string; routes: Route[] } | null>(null);

  const start = unproject(board.region, legFrom ?? from);
  const key = JSON.stringify([board.region, start.map((n) => n.toFixed(5)), stops.map((s) => s.id)]);

  // The dot drives along the road to where it should be, instead of jumping there.
  const shown = useGlide(progress, key);

  useEffect(() => {
    const m = L.map(box.current!, { scrollWheelZoom: false });
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' }).addTo(m);
    m.setView(start, 15);
    layer.current = L.layerGroup().addTo(m);
    map.current = m;
    return () => {
      m.remove();
      map.current = null;
    };
    // Created once; the effects below move it.
  }, []);

  // Roads only need working out again when the stops or the start of the leg change.
  useEffect(() => {
    let live = true;
    loadRoads(board.region).then((net) => {
      if (!live) return;
      const points: LatLon[] = [start, ...stops.map((s) => unproject(board.region, s))];
      const routes = points.slice(1).map((p, i) => shortest(net, points[i], p));
      setLegs({ key, routes });
      map.current?.fitBounds(L.latLngBounds(routes.flatMap((r) => r.path)), { padding: [44, 44], maxZoom: 17 });
    });
    return () => {
      live = false;
    };
  }, [key]);

  const ready = legs?.key === key ? legs.routes : null;
  useEffect(() => {
    const g = layer.current;
    if (!g) return;
    g.clearLayers();
    const now = ready?.length ? along(ready[0].path, shown) : { point: start, rest: [] as LatLon[] };
    // The leg being driven goes on top, also where the way back uses the same road.
    (ready ?? []).map((r, i) => ({ path: i === 0 ? now.rest : r.path, current: i === 0 })).reverse().forEach(({ path, current }) => {
      L.polyline(path, { color: '#ffffff', weight: 9, opacity: 0.9 }).addTo(g);
      L.polyline(path, { color: current ? '#1d5fa6' : '#6bb8ee', weight: 5, dashArray: pending ? '2 10' : undefined }).addTo(g);
    });
    new Map(stops.map((s) => [s.id, s])).forEach((s) => L.marker(unproject(board.region, s), { icon: icon(s.kind, s.name), keyboard: false }).addTo(g));
    L.marker(now.point, { icon: icon('you', 'You'), zIndexOffset: 1000, keyboard: false }).addTo(g);
  }, [ready, shown, pending, key]);

  const km = ready?.reduce((n, r) => n + r.km, 0);
  return (
    <div>
      <div ref={box} className="isolate h-[380px] w-full lg:h-[520px]" role="img" aria-label={`Street map with the route to ${stops.map((s) => s.name).join(', then ')}`} />
      <p className="px-5 py-3 text-[14px] text-muted">
        {stops.map((s) => s.name).join(' → ')}
        {km !== undefined && <b className="text-ink"> · {km.toFixed(1)} km by road</b>}
      </p>
    </div>
  );
}
