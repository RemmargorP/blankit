import type { Point } from '../api/types';

/** Map areas we ship offline. Boxes must match REGIONS in scripts/map/build-map.py. */
export type Region = 'bhopal' | 'delhi';

interface RegionInfo {
  title: string;
  west: number;
  east: number;
  south: number;
  north: number;
  w: number;
  h: number;
}

const region = (title: string, west: number, east: number, south: number, north: number): RegionInfo => {
  const k = Math.cos((((south + north) / 2) * Math.PI) / 180);
  return { title, west, east, south, north, w: 1000, h: Math.round(((1000 * (north - south)) / ((east - west) * k)) * 10) / 10 };
};

export const REGIONS: Record<Region, RegionInfo> = {
  bhopal: region('Central Bhopal', 77.385, 77.445, 23.215, 23.258),
  delhi: region('Kamla Nagar, Delhi', 77.165, 77.24, 28.655, 28.705),
};

/** Latitude/longitude to map units. */
export function project(r: Region, lat: number, lon: number): Point {
  const b = REGIONS[r];
  return { x: ((lon - b.west) / (b.east - b.west)) * b.w, y: ((b.north - lat) / (b.north - b.south)) * b.h };
}

/** Map units back to latitude/longitude. */
export function unproject(r: Region, p: Point): [number, number] {
  const b = REGIONS[r];
  return [b.north - (p.y / b.h) * (b.north - b.south), b.west + (p.x / b.w) * (b.east - b.west)];
}
