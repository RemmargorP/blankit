import { Ban, CheckCheck, CircleDashed, Clock3, Hourglass, PackageCheck, RotateCcw, Snowflake, Truck, TriangleAlert, Warehouse, type LucideIcon } from 'lucide-react';
import type { RequestStatus, VolunteerState } from '../api/types';

/**
 * One fixed treatment per state. Every state pairs colour with an icon and a
 * word, so none relies on colour alone.
 */
export type Tone = 'frost' | 'deep' | 'marigold' | 'pine' | 'berry' | 'quiet';

export interface StateLook {
  label: string;
  icon: LucideIcon;
  tone: Tone;
  /** basting = temporary hold; seam = committed; none = settled. */
  line: 'basting' | 'seam' | 'none';
}

export const toneClass: Record<Tone, string> = {
  frost: 'bg-frost-100 text-frost-800 ring-frost-200',
  deep: 'bg-frost-700 text-white ring-frost-700',
  marigold: 'bg-marigold-100 text-marigold-700 ring-marigold-300',
  pine: 'bg-pine-100 text-pine-700 ring-pine-500/30',
  berry: 'bg-berry-100 text-berry-700 ring-berry-500/30',
  quiet: 'bg-white text-muted ring-frost-200',
};

export const requestLook: Record<RequestStatus, StateLook> = {
  DRAFT: { label: 'Draft · not confirmed', icon: CircleDashed, tone: 'quiet', line: 'none' },
  NEEDS_RECONFIRM: { label: 'Reconfirm needed', icon: TriangleAlert, tone: 'berry', line: 'none' },
  QUEUED: { label: 'Queued', icon: Clock3, tone: 'frost', line: 'none' },
  MATCHING: { label: 'Finding a volunteer', icon: Hourglass, tone: 'marigold', line: 'basting' },
  ASSIGNED: { label: 'Volunteer assigned', icon: PackageCheck, tone: 'frost', line: 'seam' },
  IN_TRANSIT: { label: 'On the way', icon: Truck, tone: 'deep', line: 'seam' },
  DELIVERED: { label: 'Delivered', icon: CheckCheck, tone: 'pine', line: 'none' },
  PARTIAL: { label: 'Partly delivered', icon: CheckCheck, tone: 'pine', line: 'none' },
  CANCELLED: { label: 'Cancelled', icon: Ban, tone: 'quiet', line: 'none' },
};

export const volunteerLook: Record<VolunteerState, StateLook> = {
  available: { label: 'Available', icon: Snowflake, tone: 'frost', line: 'none' },
  offered: { label: 'Holding an offer', icon: Hourglass, tone: 'marigold', line: 'basting' },
  on_trip: { label: 'On a trip', icon: Truck, tone: 'deep', line: 'seam' },
  cooldown: { label: 'Resting', icon: Clock3, tone: 'quiet', line: 'none' },
  off_shift: { label: 'Off shift', icon: Ban, tone: 'quiet', line: 'none' },
};

/** Stock states for the ledger and custody displays. */
export const stockLook = {
  available: { label: 'Available at hub', icon: Warehouse, tone: 'frost' },
  held: { label: 'Held for an offer', icon: Hourglass, tone: 'marigold' },
  committed: { label: 'Committed · reserved', icon: PackageCheck, tone: 'frost' },
  awaiting: { label: 'Awaiting volunteer', icon: Hourglass, tone: 'marigold' },
  carrying: { label: 'Loaded · carrying', icon: Truck, tone: 'deep' },
  delivered: { label: 'Delivered', icon: CheckCheck, tone: 'pine' },
  returned: { label: 'Returned to hub', icon: RotateCcw, tone: 'quiet' },
} as const satisfies Record<string, { label: string; icon: LucideIcon; tone: Tone }>;
