import type { Region } from './regions';

export type LatLon = [number, number];
export interface Route {
  path: LatLon[];
  km: number;
}

interface RoadFile {
  nodes: number[];
  edges: [number, number, number, number, number[]][];
}
interface Network {
  at: (i: number) => LatLon;
  count: number;
  next: { to: number; metres: number; shape: LatLon[] }[][];
}

const FILES: Record<Region, () => Promise<{ default: unknown }>> = {
  delhi: () => import('./delhi.roads.json'),
  bhopal: () => import('./bhopal.roads.json'),
};
const cache = new Map<Region, Promise<Network>>();

const pairs = (flat: number[]) => Array.from({ length: flat.length / 2 }, (_, i): LatLon => [flat[i * 2] / 1e5, flat[i * 2 + 1] / 1e5]);

export function loadRoads(region: Region): Promise<Network> {
  let found = cache.get(region);
  if (!found) {
    found = FILES[region]().then((m) => {
      const file = m.default as RoadFile;
      const points = pairs(file.nodes);
      const next: Network['next'] = points.map(() => []);
      for (const [a, b, metres, oneWay, flat] of file.edges) {
        const shape = pairs(flat);
        next[a].push({ to: b, metres, shape });
        if (!oneWay) next[b].push({ to: a, metres, shape: [...shape].reverse() });
      }
      return { at: (i) => points[i], count: points.length, next };
    });
    cache.set(region, found);
  }
  return found;
}

export function metres(a: LatLon, b: LatLon) {
  const k = Math.cos((a[0] * Math.PI) / 180);
  return Math.hypot((a[0] - b[0]) * 111195, (a[1] - b[1]) * 111195 * k);
}

function nearest(net: Network, p: LatLon) {
  let best = 0;
  for (let i = 1; i < net.count; i++) if (metres(net.at(i), p) < metres(net.at(best), p)) best = i;
  return best;
}

/** Shortest way along real streets between two points (Dijkstra with a binary heap). */
export function shortest(net: Network, from: LatLon, to: LatLon): Route {
  const [start, end] = [nearest(net, from), nearest(net, to)];
  const dist = new Float64Array(net.count).fill(Infinity);
  const came: ({ from: number; shape: LatLon[] } | undefined)[] = [];
  const heap: [number, number][] = [[0, start]];
  dist[start] = 0;
  while (heap.length) {
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length) {
      let i = 0;
      for (;;) {
        let c = i * 2 + 1;
        if (c >= heap.length) break;
        if (c + 1 < heap.length && heap[c + 1][0] < heap[c][0]) c++;
        if (heap[c][0] >= last[0]) break;
        heap[i] = heap[c];
        i = c;
      }
      heap[i] = last;
    }
    const [d, at] = top;
    if (at === end) break;
    if (d > dist[at]) continue;
    for (const road of net.next[at]) {
      const total = d + road.metres;
      if (total >= dist[road.to]) continue;
      dist[road.to] = total;
      came[road.to] = { from: at, shape: road.shape };
      let i = heap.push([total, road.to]) - 1;
      while (i > 0) {
        const up = (i - 1) >> 1;
        if (heap[up][0] <= total) break;
        heap[i] = heap[up];
        i = up;
      }
      heap[i] = [total, road.to];
    }
  }
  const path: LatLon[] = [net.at(end)];
  for (let at = end; at !== start && came[at]; at = came[at]!.from) path.unshift(net.at(came[at]!.from), ...came[at]!.shape);
  const full: LatLon[] = [from, ...path, to];
  return { path: full, km: full.slice(1).reduce((n, p, i) => n + metres(full[i], p), 0) / 1000 };
}

/** The point a given share (0–1) of the way along a path. */
export function along(path: LatLon[], share: number): { point: LatLon; rest: LatLon[] } {
  const total = path.slice(1).reduce((n, p, i) => n + metres(path[i], p), 0);
  let left = total * Math.max(0, Math.min(1, share));
  for (let i = 1; i < path.length; i++) {
    const step = metres(path[i - 1], path[i]);
    if (left <= step && step > 0) {
      const f = left / step;
      const point: LatLon = [path[i - 1][0] + (path[i][0] - path[i - 1][0]) * f, path[i - 1][1] + (path[i][1] - path[i - 1][1]) * f];
      return { point, rest: [point, ...path.slice(i)] };
    }
    left -= step;
  }
  const end = path[path.length - 1];
  return { point: end, rest: [end] };
}
