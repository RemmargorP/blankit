import { useEffect, useRef, useState } from 'react';

/** Moves smoothly towards each new value. A new `key` (another leg) jumps straight to it. */
export function useGlide(target: number, key: string, ms = 1800) {
  const [shown, setShown] = useState(target);
  const at = useRef({ value: target, key });
  useEffect(() => {
    const from = at.current.value;
    const jump = at.current.key !== key || target <= from || matchMedia('(prefers-reduced-motion: reduce)').matches;
    at.current.key = key;
    if (jump) {
      at.current.value = target;
      setShown(target);
      return;
    }
    const began = performance.now();
    let frame = requestAnimationFrame(function step(now) {
      const t = Math.min(1, (now - began) / ms);
      at.current.value = from + (target - from) * (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
      setShown(at.current.value);
      if (t < 1) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [target, key, ms]);
  return at.current.key === key ? shown : target;
}
