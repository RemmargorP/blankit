import type { Actor, Config, Place, Point, Shelter, Volunteer } from '../api/types';

/**
 * Seeded demo world. Everything here is synthetic: shelter names, volunteer
 * names and all positions are invented and placed on an OpenStreetMap extract
 * of central Bhopal purely for orientation. No real addresses or people.
 */

export const DEFAULT_CONFIG: Config = {
  cooldownMinutes: 15,
  bulkThreshold: 100,
  jobOfferSeconds: 90,
  detourOfferSeconds: 180,
  detourMaxMinutes: 5,
  surplusPublishMinutes: 5,
  confirmationTtlMinutes: 120,
  stopHandlingMinutes: 2,
};

export const INITIAL_STOCK = 300;

export const HUB: Place = { id: 'hub', kind: 'hub', name: 'Central Hub', area: 'Collection point', x: 600, y: 470 };

export const SHELTER_PLACES: Place[] = [
  { id: 'pl-a', kind: 'shelter', name: 'Shelter A', area: 'Night shelter · north-east', x: 820, y: 250 },
  { id: 'pl-b', kind: 'shelter', name: 'Shelter B', area: 'Community hall · east', x: 893, y: 400 },
  { id: 'pl-c', kind: 'shelter', name: 'Shelter C', area: 'Family shelter · south-west', x: 340, y: 600 },
];

export const SHELTERS: Shelter[] = [
  { id: 'sh-a', name: 'Shelter A', area: 'Night shelter · north-east', placeId: 'pl-a', hubId: 'hub', verified: true },
  { id: 'sh-b', name: 'Shelter B', area: 'Community hall · east', placeId: 'pl-b', hubId: 'hub', verified: true },
  { id: 'sh-c', name: 'Shelter C', area: 'Family shelter · south-west', placeId: 'pl-c', hubId: 'hub', verified: true },
];

interface VolunteerSeed {
  id: string;
  name: string;
  capacity: number;
  position: Point;
  tripsToday: number;
  pairCount: number;
  cooldownMinutesLeft?: number;
  onShift?: boolean;
}

export const VOLUNTEER_SEEDS: VolunteerSeed[] = [
  { id: 'v-asha', name: 'Asha', capacity: 30, position: { x: 520, y: 520 }, tripsToday: 0, pairCount: 0 },
  { id: 'v-kabir', name: 'Kabir', capacity: 30, position: { x: 640, y: 400 }, tripsToday: 1, pairCount: 1 },
  { id: 'v-meera', name: 'Meera', capacity: 60, position: { x: 420, y: 330 }, tripsToday: 0, pairCount: 0 },
  { id: 'v-ravi', name: 'Ravi', capacity: 35, position: { x: 700, y: 560 }, tripsToday: 2, pairCount: 0, cooldownMinutesLeft: 12 },
  { id: 'v-dev', name: 'Dev', capacity: 8, position: { x: 560, y: 610 }, tripsToday: 0, pairCount: 0 },
  { id: 'v-zoya', name: 'Zoya', capacity: 150, position: { x: 250, y: 470 }, tripsToday: 0, pairCount: 0 },
];

export function seedVolunteers(now: number): Volunteer[] {
  return VOLUNTEER_SEEDS.map((s) => ({
    id: s.id,
    name: s.name,
    capacity: s.capacity,
    position: { ...s.position },
    state: 'available',
    tripsToday: s.tripsToday,
    pairCount: s.pairCount,
    cooldownUntil: s.cooldownMinutesLeft ? now + s.cooldownMinutesLeft * 60_000 : undefined,
    onShift: s.onShift ?? true,
  }));
}

export const ACTORS: Actor[] = [
  { id: 'act-hub', role: 'hub', name: 'Central Hub (main)', main: true },
  ...SHELTERS.map<Actor>((s) => ({ id: `act-${s.id}`, role: 'shelter', name: s.name, shelterId: s.id })),
  ...VOLUNTEER_SEEDS.map<Actor>((v) => ({ id: `act-${v.id}`, role: 'volunteer', name: v.name, volunteerId: v.id })),
];

/**
 * Deterministic simulated travel time in whole minutes between two map points.
 * Map units are ~6.14 m; city driving ~18 km/h on a grid, so Manhattan distance
 * × 0.0205 min/unit. Works for any point, including mid-route positions.
 */
export function travelMinutes(a: Point, b: Point): number {
  const d = Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
  return Math.round(d * 0.0205);
}
