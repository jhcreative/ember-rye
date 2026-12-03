// Pure resize math for the DragHandle primitive — kept in a plain `.ts` module (no
// JSX) so Vitest's node environment can unit-test it directly (vitest.config.ts only
// includes `app/**/*.test.ts`). The DragHandle component is a thin shell over these.

/**
 * Clamp `n` into `[min, max]`. Guards an inverted range (`max < min`) the same way
 * the original WidthHandle did — it never returns below `min`, so a momentarily
 * degenerate container (max measured smaller than min) still yields `min`, not a
 * value above an undersized max.
 */
export function clampValue(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(n, Math.max(min, max)));
}

export interface KeyResizeOptions {
  value: number;
  min: number;
  max: number;
  /** ←/→ increment. */
  step: number;
  /** Shift+←/→ increment. */
  shiftStep: number;
  /** Home target. */
  homeValue: number;
  /** End target. */
  endValue: number;
  shiftKey: boolean;
}

/**
 * The next clamped value for a recognised horizontal resize key, or `null` when the
 * key isn't one we handle — so the host's `onKeyDown` can no-op (and NOT
 * `preventDefault`) on every other key. Mirrors the key ladder the WidthHandle used
 * (ArrowLeft/ArrowRight/Home/End, shift = larger step), parameterised so it carries
 * no Section-specific constants.
 */
export function nextValueForKey(key: string, o: KeyResizeOptions): number | null {
  const step = o.shiftKey ? o.shiftStep : o.step;
  switch (key) {
    case "ArrowLeft":
      return clampValue(o.value - step, o.min, o.max);
    case "ArrowRight":
      return clampValue(o.value + step, o.min, o.max);
    case "Home":
      return clampValue(o.homeValue, o.min, o.max);
    case "End":
      return clampValue(o.endValue, o.min, o.max);
    default:
      return null;
  }
}
