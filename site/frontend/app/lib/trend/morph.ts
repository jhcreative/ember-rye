// Line morphing between states (Jony §7.2, D-47). Pure math; the component drives it with
// requestAnimationFrame because CSS transitions on a path's `d` don't exist in Safari.
//
// RESAMPLE, THEN TWEEN Y. When the bucket count changes (24 → 7), the OLD line is sampled at
// the NEW state's x positions by linear interpolation along the old polyline, and only y moves.
// A point in a gap of either state is null for the whole tween: a segment that exists only in
// the new state appears on the last frame, one that exists only in the old state disappears on
// the first. Nothing is ever drawn across a "no record" gap, not even for 200ms.
//
// NO DEPENDENCY for the easing: the house curve is cubic-bezier(0.2, 0, 0, 1) ($tlr-motion-ease),
// evaluated here by bisection on x — twenty lines we own instead of a tweening library.

import type { Pt } from "./geometry";

export function cubicBezier(x1: number, y1: number, x2: number, y2: number) {
  const bez = (t: number, a: number, b: number) =>
    3 * a * t * (1 - t) ** 2 + 3 * b * t ** 2 * (1 - t) + t ** 3;
  return (x: number): number => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let lo = 0;
    let hi = 1;
    let t = x;
    for (let i = 0; i < 30; i++) {
      t = (lo + hi) / 2;
      if (bez(t, x1, x2) < x) lo = t;
      else hi = t;
    }
    return bez(t, y1, y2);
  };
}

export const houseEase = cubicBezier(0.2, 0, 0, 1);

/** Sample the old polyline at each new x. Null inside an old gap or outside the old line. */
export function resampleOnto(
  old: readonly Pt[],
  xs: readonly number[],
): (number | null)[] {
  return xs.map((x) => {
    for (let i = 0; i < old.length; i++) {
      const a = old[i];
      if (a.x === x) return a.y;
      const b = old[i + 1];
      if (b && a.x < x && x < b.x) {
        if (a.y === null || b.y === null) return null;
        return (
          Math.round((a.y + ((x - a.x) / (b.x - a.x)) * (b.y - a.y)) * 100) /
          100
        );
      }
    }
    return null;
  });
}

/** The frame at progress k ∈ [0, 1]: lerp where both states have a point, null elsewhere, and
 *  exactly the target at k = 1. */
export function interpolateYs(
  from: readonly (number | null)[],
  to: readonly (number | null)[],
  k: number,
): (number | null)[] {
  if (k >= 1) return [...to];
  return to.map((b, i) => {
    const a = from[i];
    if (a === null || a === undefined || b === null) return null;
    return Math.round((a + (b - a) * k) * 100) / 100;
  });
}

/** Read a duration custom property ("200ms" / "0.2s") so JS motion honors $tlr-motion-scale. */
export function cssDurationMs(value: string, fallback: number): number {
  const v = value.trim();
  const n = parseFloat(v);
  if (!Number.isFinite(n)) return fallback;
  return v.endsWith("ms") ? n : v.endsWith("s") ? n * 1000 : n;
}
