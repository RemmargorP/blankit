import { clsx } from 'clsx';
import type { Shelf } from '../api';

/** At or below this share of the shelves, a hub is running low. */
const LOW = 0.3;
export const isLow = (s: Shelf) => s.max > 0 && s.stock / s.max <= LOW;

/** How full a hub is: light blue when full, darker as it empties. */
export function StockBar({ shelf, size = 'md' }: { shelf: Shelf; size?: 'sm' | 'md' }) {
  const share = shelf.max > 0 ? Math.min(1, shelf.stock / shelf.max) : 0;
  const percent = Math.round(share * 100);
  return (
    <div>
      <p className="flex items-baseline justify-between gap-3">
        <span>
          <b className={clsx('num leading-none', size === 'md' ? 'text-[42px]' : 'text-[24px]')}>{shelf.stock}</b>
          <span className="ml-1.5 text-[14.5px] text-muted">of {shelf.max}</span>
        </span>
        {isLow(shelf) && <span className="text-[14px] font-semibold text-frost-900">Running low</span>}
      </p>
      <div role="meter" aria-label={`Stock at ${shelf.name}`} aria-valuemin={0} aria-valuemax={shelf.max} aria-valuenow={shelf.stock} className={clsx('mt-2.5 w-full overflow-hidden rounded-full bg-frost-50 ring-1 ring-frost-200', size === 'md' ? 'h-6' : 'h-3')}>
        <div
          className="h-full rounded-full transition-[width,background-color] duration-700 ease-out"
          style={{ width: `${share > 0 ? Math.max(percent, 3) : 0}%`, backgroundColor: `color-mix(in oklab, var(--color-frost-300) ${percent}%, var(--color-frost-900))` }}
        />
      </div>
    </div>
  );
}
