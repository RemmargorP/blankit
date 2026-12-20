import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useEffect, useRef, useState } from 'react';
import type { Board, Trip } from '../api/types';
import { useGlide } from '../lib/glide';
import { unproject } from '../map/regions';
import { along, loadRoads, shortest, type LatLon } from '../map/roads';
import { useSession } from '../state/session';

const pin = (cls: string) => L.divIcon({ className: '', iconSize: [0, 0], html: `<span class="route-pin ${cls}"></span>` });
const text = (s: string) => {
  const el = document.createElement('span');
  el.textContent = s;
  return el;
};

/** Every hub, shelter and driver, with the roads each active trip still has to take. */
export function OverviewMap({ board }: { board: Board }) {
  const { selection, select } = useSession();
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const [net, setNet] = useState<Awaited<ReturnType<typeof loadRoads>> | null>(null);
  const roads = useRef(new Map<string, LatLon[]>());

  useEffect(() => {
    const m = L.map(box.current!, { scrollWheelZoom: false });
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' }).addTo(m);
    m.fitBounds(L.latLngBounds([...board.places, ...board.volunteers.map((v) => v.position)].map((p) => unproject(board.region, p))), { padding: [28, 28] });
    layer.current = L.layerGroup().addTo(m);
    map.current = m;
    loadRoads(board.region).then(setNet);
    return () => {
      m.remove();
      map.current = null;
    };
    // Created once; the effect below redraws it.
  }, []);

  const at = (p: { x: number; y: number }) => unproject(board.region, p);
  const active = board.trips.filter((t) => t.status === 'RESERVED' || t.status === 'LOADED' || t.status === 'RETURNING');

  // Hubs, shelters and drivers who are standing still.
  useEffect(() => {
    const g = layer.current;
    if (!g) return;
    g.clearLayers();
    for (const p of board.places) {
      L.marker(at(p), { icon: pin(`route-pin-${p.kind}`), title: p.name, alt: p.name })
        .bindTooltip(text(p.name), { permanent: p.kind === 'hub', direction: 'top', offset: [0, -10], className: 'map-tip' })
        .addTo(g);
    }
    for (const v of board.volunteers) {
      if (net && active.some((t) => t.volunteerId === v.id)) continue;
      const chosen = selection.volunteerId === v.id;
      L.marker(at(v.position), { icon: pin(`route-pin-driver ${v.onShift ? 'is-online' : 'is-offline'} ${chosen ? 'is-chosen' : ''}`), zIndexOffset: chosen ? 2000 : 1000, title: v.name, alt: v.name })
        .bindTooltip(text(v.name), { permanent: chosen, direction: 'bottom', offset: [0, 8], className: 'map-tip' })
        .on('click', () => select({ ...selection, volunteerId: chosen ? undefined : v.id }))
        .addTo(g);
    }
  }, [board, net, selection]);

  const road = (a: LatLon, b: LatLon) => {
    const key = [...a, ...b].map((n) => n.toFixed(5)).join();
    if (!roads.current.has(key)) roads.current.set(key, shortest(net!, a, b).path);
    return roads.current.get(key)!;
  };

  return (
    <>
      <div ref={box} className="isolate h-[380px] w-full lg:h-[460px]" role="region" aria-label="Map of every hub, shelter and driver" />
      {net && map.current && active.map((t) => <Driving key={t.id} map={map.current!} trip={t} board={board} road={road} />)}
    </>
  );
}

/** One trip under way: the roads still ahead, and its driver moving along them. */
function Driving({ map, trip: t, board, road }: { map: L.Map; trip: Trip; board: Board; road: (a: LatLon, b: LatLon) => LatLon[] }) {
  const { selection, select } = useSession();
  const layer = useRef<L.LayerGroup | null>(null);
  const stops = t.stops.slice(t.nextStop).filter((s) => s.status === 'pending');
  const points = [t.legFrom, ...stops.map((s) => board.places.find((p) => p.id === s.placeId)!)].map((p) => unproject(board.region, p));
  const key = JSON.stringify(points.map((p) => p.map((n) => n.toFixed(5))));
  const shown = useGlide(t.progress, key);
  const chosen = selection.volunteerId === t.volunteerId;
  const name = board.volunteers.find((v) => v.id === t.volunteerId)?.name ?? '';

  useEffect(() => {
    const g = L.layerGroup().addTo(map);
    layer.current = g;
    return () => void g.remove();
  }, [map]);

  useEffect(() => {
    const g = layer.current;
    if (!g || points.length < 2) return;
    g.clearLayers();
    const paths = points.slice(1).map((p, i) => road(points[i], p));
    const here = along(paths[0], shown);
    [here.rest, ...paths.slice(1)].forEach((path) => {
      L.polyline(path, { color: '#ffffff', weight: chosen ? 9 : 7, opacity: 0.9, interactive: false }).addTo(g);
      L.polyline(path, { color: chosen ? '#1d5fa6' : '#6bb8ee', weight: chosen ? 5 : 4, interactive: false }).addTo(g);
    });
    L.marker(here.point, { icon: pin(`route-pin-driver is-driving ${chosen ? 'is-chosen' : ''}`), zIndexOffset: 2000, title: name, alt: name })
      .bindTooltip(text(name), { permanent: true, direction: 'bottom', offset: [0, 8], className: 'map-tip' })
      .on('click', () => select({ ...selection, volunteerId: chosen ? undefined : t.volunteerId }))
      .addTo(g);
  }, [key, shown, chosen, name]);
  return null;
}
