// Trend geometry: the house chart's numbers (BACKLOG-0284, ADR-0108). Pure: no DOM, no React.
// Every coordinate the chart draws is pinned by a unit test.
//
// John, 2026-09-30: "we should have trend bloc house style primitive that reflects Tufte's tell
// the truth imperative by having consistent axis increments, min ticks on chart and some kind of
// ink weight pop. right now in site analytics boxes stretch left to right, reflecting different
// relationship depending on browser and squash the top to bottom axis minimizing understanding of
// change."
//
// THE SHAPE IS FIXED. A size is a viewBox in pixels, drawn with `preserveAspectRatio="xMinYMid
// meet"` and a CSS width no larger than that viewBox. So a slope is the same slope on every
// screen: a narrow container shrinks the whole chart and keeps its aspect; a wide one leaves
// whitespace. (The old sparkline was 600×32 stretched with "none", so its slope was the
// browser's.) Two sizes:
//   - `block`: a chart with its own axis;
//   - `mini`: a word-sized line for a table cell, which reads against a column's shared scale.
//
// THE AXES DON'T LIE:
//   - counts start at zero;
//   - the top of the y axis is a "nice" number (1, 2 or 5 × 10ⁿ) at or above the peak;
//   - buckets are equally spaced;
//   - ticks are minimal: 0 and the nice max on y, the period's ends plus regular steps on x;
//   - the axis line is a range frame (the y line spans 0..max), with no gridlines.
//
// NULL IS NOT ZERO (D-12, kept). A bucket with no record breaks the line; it's never drawn as 0.

export type TrendSize = "block" | "mini";
export type Value = number | null;
export interface Pt {
  x: number;
  y: number | null;
}

export interface Frame {
  /** viewBox width and height, px. */
  w: number;
  h: number;
  /** The plot area inside it. */
  left: number;
  right: number;
  top: number;
  baseline: number;
}

// block: 360×84, a y-label gutter on the left and room under the baseline for the time labels.
// mini: 120×28, no labels, a hair of inset so the round caps and the end dot aren't clipped.
export const FRAMES: Record<TrendSize, Frame> = {
  block: { w: 360, h: 84, left: 34, right: 352, top: 14, baseline: 62 },
  mini: { w: 120, h: 28, left: 3, right: 114, top: 4, baseline: 24 },
};

const r2 = (n: number) => Math.round(n * 100) / 100;

/** The smallest 1-2-5 × 10ⁿ at or above `peak`; 1 when there is nothing to show. */
export function niceMax(peak: number): number {
  if (!(peak > 0)) return 1;
  const mag = 10 ** Math.floor(Math.log10(peak));
  for (const step of [1, 2, 5, 10]) if (step * mag >= peak) return step * mag;
  return 10 * mag;
}

/** The peak over the covered buckets; 0 when none. */
export function peakOf(values: readonly Value[]): number {
  let peak = 0;
  for (const v of values) if (v !== null && v > peak) peak = v;
  return peak;
}

/** x of bucket `i` of `n`: equal steps across the plot, so bucket 3 of 7 sits in the same place
 *  in every chart of the same size. */
export function xOf(frame: Frame, i: number, n: number): number {
  return n > 1
    ? r2(frame.left + (i / (n - 1)) * (frame.right - frame.left))
    : frame.left;
}

/** y of a count on a zero-based scale to `max`. */
export function yOf(frame: Frame, v: number, max: number): number {
  return r2(
    frame.baseline - (Math.min(v, max) / max) * (frame.baseline - frame.top),
  );
}

/** The drawn points. `n` is the period's full bucket count; `values` may be shorter (Today stops
 *  at the current hour while its axis spans the day). */
export function points(
  frame: Frame,
  values: readonly Value[],
  n: number,
  max: number,
): Pt[] {
  return values.map((v, i) => ({
    x: xOf(frame, i, n),
    y: v === null ? null : yOf(frame, v, max),
  }));
}

/** One path, broken at every null. A lone covered bucket is a zero-length subpath, which a round
 *  cap draws as a dot, so a single real reading still shows. */
export function linePath(pts: readonly Pt[]): string {
  let d = "";
  let open = false;
  for (let i = 0; i < pts.length; i++) {
    const { x, y } = pts[i];
    if (y === null) {
      open = false;
      continue;
    }
    if (!open) {
      d += `M${x} ${y}`;
      const next = pts[i + 1];
      if (!next || next.y === null) d += `L${x} ${y}`;
      open = true;
    } else {
      d += `L${x} ${y}`;
    }
  }
  return d;
}

/** The last drawn point and its value, or null when nothing was covered. */
export function lastPoint(
  pts: readonly Pt[],
  values: readonly Value[],
): { x: number; y: number; value: number } | null {
  for (let i = pts.length - 1; i >= 0; i--) {
    const v = values[i];
    const y = pts[i].y;
    if (y !== null && v !== null) return { x: pts[i].x, y, value: v };
  }
  return null;
}

/** Which buckets carry an x label: the period's two ends plus regular steps (every 6 hours on
 *  Today; every day of a week; every 7th day of 30, counted back from today). */
export function xTickIndexes(n: number, bucket: "hour" | "day"): number[] {
  if (n <= 0) return [];
  let idx: number[];
  if (bucket === "hour") idx = [0, 6, 12, 18, n - 1];
  else if (n <= 7) idx = Array.from({ length: n }, (_, i) => i);
  else {
    idx = [];
    for (let i = n - 1; i >= 0; i -= 7) idx.unshift(i);
    // The first day is always labelled. A step that lands within 3 days of it would print two
    // labels on top of each other, so the first day takes that step's place instead.
    if (idx[0] !== 0) {
      if (idx[0] <= 3) idx[0] = 0;
      else idx.unshift(0);
    }
  }
  return idx.filter((i, k, a) => i < n && a.indexOf(i) === k);
}

/**
 * How many buckets to DRAW (D-11, kept). Daily periods draw them all. Today draws through the
 * hour holding `now` and not one bucket after: the API zero-fills 24 hours, and drawing the
 * future hours as zeros would show a collapse that hasn't happened yet.
 */
export function drawnCount(
  points: ReadonlyArray<{ t: string }>,
  bucket: "hour" | "day",
  nowIso: string,
): number {
  if (bucket === "day") return points.length;
  const now = Date.parse(nowIso);
  let n = 0;
  for (const p of points) if (Date.parse(p.t) <= now) n++;
  return n;
}
