import { clsx } from 'clsx';
import { Check, LoaderCircle, Minus, Plus, type LucideIcon } from 'lucide-react';
import { Checkbox as RCheckbox } from 'radix-ui';
import { forwardRef, useId, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { mmss } from '../lib/format';
import { toneClass, type Tone } from '../lib/states';
import { useNow } from '../state/session';

/* ---------- Button ---------- */

type Variant = 'primary' | 'secondary' | 'quiet' | 'danger' | 'warm';
const variants: Record<Variant, string> = {
  primary: 'bg-frost-700 text-white shadow-[0_1px_0_rgb(255_255_255/0.2)_inset,0_6px_16px_-6px_rgb(23_76_134/0.6)] hover:bg-frost-800 active:translate-y-px',
  secondary: 'bg-white text-frost-800 ring-2 ring-frost-200 hover:ring-frost-300 hover:bg-frost-50',
  quiet: 'text-frost-700 hover:bg-frost-100',
  danger: 'bg-white text-berry-700 ring-2 ring-berry-100 hover:bg-berry-50',
  warm: 'bg-marigold-400 text-[#3b2500] hover:bg-[#e99d2c] shadow-[0_6px_16px_-6px_rgb(242_169_59/0.7)]',
};

export const Button = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; icon?: LucideIcon; busy?: boolean; size?: 'md' | 'lg' | 'sm' }>(
  function Button({ variant = 'primary', icon: Icon, busy, size = 'md', className, children, disabled, ...rest }, ref) {
    return (
      <button
        ref={ref}
        disabled={disabled || busy}
        className={clsx(
          'inline-flex items-center justify-center gap-2 rounded-xl font-semibold transition-[background,box-shadow,transform,color] duration-150 disabled:cursor-not-allowed disabled:opacity-50 select-none',
          size === 'sm' && 'h-9 px-3 text-sm',
          size === 'md' && 'h-11 px-4 text-[15px]',
          size === 'lg' && 'h-14 px-6 text-base',
          variants[variant],
          className,
        )}
        {...rest}
      >
        {busy ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : Icon ? <Icon className="size-[18px]" aria-hidden /> : null}
        {children}
      </button>
    );
  },
);

/* ---------- Panel ---------- */

export function Panel({ title, action, children, className, padded = true, as: As = 'section' }: { title?: ReactNode; action?: ReactNode; children: ReactNode; className?: string; padded?: boolean; as?: 'section' | 'div' | 'aside' }) {
  return (
    <As className={clsx('rounded-[var(--radius-quilt)] bg-cotton shadow-[var(--shadow-quilt)]', padded && 'p-5', className)}>
      {(title || action) && (
        <header className={clsx('mb-4 flex items-center justify-between gap-3', !padded && 'px-5 pt-5')}>
          {title && <h2 className="text-[19px] font-bold leading-tight">{title}</h2>}
          {action}
        </header>
      )}
      {children}
    </As>
  );
}

/** Running-stitch divider. */
export function Stitch({ className, tone = 'frost' }: { className?: string; tone?: 'frost' | 'marigold' }) {
  return (
    <div
      aria-hidden
      className={clsx('h-[2px] w-full', className)}
      style={{ backgroundImage: `linear-gradient(90deg, ${tone === 'frost' ? 'var(--color-frost-200)' : 'var(--color-marigold-300)'} 0 58%, transparent 58% 100%)`, backgroundSize: '14px 2px' }}
    />
  );
}

/* ---------- Tag ---------- */

export function Tag({ tone, icon: Icon, children, className, line }: { tone: Tone; icon?: LucideIcon; children: ReactNode; className?: string; line?: 'basting' | 'seam' | 'none' }) {
  return (
    <span
      className={clsx(
        'inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-[13px] font-semibold leading-none ring-1',
        toneClass[tone],
        line === 'basting' && '!ring-0 outline-2 outline-dashed outline-marigold-400',
        className,
      )}
    >
      {Icon && <Icon className="size-3.5" aria-hidden strokeWidth={2.4} />}
      {children}
    </span>
  );
}

/* ---------- Countdown ---------- */

/** Display-only countdown against server time. Hitting zero never decides anything. */
export function Countdown({ until, total, label = 'left', className, onZero }: { until: number; total?: number; label?: string; className?: string; onZero?: ReactNode }) {
  const now = useNow();
  const left = until - now;
  const pct = total ? Math.max(0, Math.min(1, left / total)) : undefined;
  if (left <= 0) return <span className={clsx('text-sm font-semibold text-muted', className)}>{onZero ?? 'Checking with server…'}</span>;
  return (
    <span className={clsx('inline-flex flex-col items-end', className)} aria-live="off">
      <span className={clsx('num text-[26px] font-bold leading-none', left < 30_000 ? 'text-berry-700' : 'text-frost-800')}>
        {mmss(left)}
        <span className="ml-1 text-[13px] font-semibold text-muted">{label}</span>
      </span>
      {pct !== undefined && (
        <span className="mt-2 block h-1.5 w-24 overflow-hidden rounded-full bg-frost-100" aria-hidden>
          <span className={clsx('block h-full rounded-full transition-[width] duration-300 ease-linear', left < 30_000 ? 'bg-berry-500' : 'bg-marigold-400')} style={{ width: `${pct * 100}%` }} />
        </span>
      )}
    </span>
  );
}

/* ---------- Quantity stepper ---------- */

export function Stepper({ value, onChange, min = 0, max, label, id, size = 'md' }: { value: number; onChange: (n: number) => void; min?: number; max?: number; label: string; id?: string; size?: 'md' | 'lg' }) {
  const auto = useId();
  const inputId = id ?? auto;
  const clamp = (n: number) => Math.max(min, max === undefined ? n : Math.min(max, n));
  // What is typed is kept as text, so the box can be empty and never shows a leading zero.
  const [text, setText] = useState(String(value));
  const [typing, setTyping] = useState(false);
  const step = (n: number) => {
    setText(String(clamp(n)));
    onChange(clamp(n));
  };
  return (
    // The box sits at the bottom, so side-by-side fields line up even when one label wraps.
    <div className="flex h-full flex-col justify-end gap-1.5">
      <label htmlFor={inputId} className="text-sm font-semibold text-muted">
        {label}
      </label>
      <div className={clsx('flex items-stretch overflow-hidden rounded-xl bg-white ring-2 ring-frost-200 focus-within:ring-frost-400', size === 'lg' ? 'h-14' : 'h-11')}>
        <button type="button" className="grid w-11 shrink-0 place-items-center text-frost-700 hover:bg-frost-50 disabled:opacity-40" onClick={() => step(value - 1)} disabled={value <= min} aria-label={`Decrease ${label}`}>
          <Minus className="size-4" />
        </button>
        <input
          id={inputId}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          value={typing ? text : String(value)}
          onFocus={(e) => {
            setText(String(value));
            setTyping(true);
            e.target.select();
          }}
          onBlur={() => setTyping(false)}
          onChange={(e) => {
            const digits = e.target.value.replace(/\D/g, '').replace(/^0+(?=\d)/, '').slice(0, 6);
            const n = Number(digits);
            setText(max !== undefined && n > max ? String(max) : digits);
            onChange(clamp(n));
          }}
          className={clsx('num w-full min-w-0 bg-transparent text-center font-bold outline-none', size === 'lg' ? 'text-2xl' : 'text-lg')}
        />
        <button type="button" className="grid w-11 shrink-0 place-items-center text-frost-700 hover:bg-frost-50 disabled:opacity-40" onClick={() => step(value + 1)} disabled={max !== undefined && value >= max} aria-label={`Increase ${label}`}>
          <Plus className="size-4" />
        </button>
      </div>
    </div>
  );
}

/** Green when someone is on shift, red when they are not. */
export function StatusDot({ online }: { online: boolean }) {
  return <span role="img" aria-label={online ? 'Online' : 'Offline'} title={online ? 'Online' : 'Offline'} className={clsx('inline-block size-2.5 shrink-0 rounded-full', online ? 'bg-pine-500' : 'bg-berry-500')} />;
}

/* ---------- Checkbox ---------- */

export function Checkbox({ checked, onChange, children, id }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode; id?: string }) {
  const auto = useId();
  const cid = id ?? auto;
  return (
    <div className="flex items-start gap-3">
      <RCheckbox.Root
        id={cid}
        checked={checked}
        onCheckedChange={(v) => onChange(v === true)}
        className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-md bg-white ring-2 ring-frost-300 data-[state=checked]:bg-frost-700 data-[state=checked]:ring-frost-700"
      >
        <RCheckbox.Indicator>
          <Check className="size-4 text-white" strokeWidth={3} />
        </RCheckbox.Indicator>
      </RCheckbox.Root>
      <label htmlFor={cid} className="text-[15px] leading-snug">
        {children}
      </label>
    </div>
  );
}

/* ---------- Small pieces ---------- */

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-sm font-semibold text-muted">{label}</span>
      {children}
      {hint && <span className="text-[13px] text-muted">{hint}</span>}
    </div>
  );
}

export function Empty({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-frost-200 px-6 py-10 text-center">
      <Icon className="size-7 text-frost-400" aria-hidden />
      <p className="font-display text-lg font-bold">{title}</p>
      {children && <div className="max-w-sm text-[15px] text-muted">{children}</div>}
    </div>
  );
}

/** Big whole-unit count with a label under it. */
export function Count({ n, label, tone = 'ink', size = 'md' }: { n: number; label: string; tone?: 'ink' | 'muted' | 'pine' | 'marigold' | 'deep'; size?: 'md' | 'lg' }) {
  const color = { ink: 'text-ink', muted: 'text-muted', pine: 'text-pine-700', marigold: 'text-marigold-700', deep: 'text-frost-700' }[tone];
  return (
    <div className="flex flex-col">
      <span className={clsx('num font-bold leading-none', size === 'lg' ? 'text-[40px]' : 'text-[28px]', color)}>{n}</span>
      <span className="mt-1.5 text-[13px] font-semibold text-muted">{label}</span>
    </div>
  );
}
