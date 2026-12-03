import { describe, expect, it } from "vitest";

import {
  FRAMES,
  lastPoint,
  linePath,
  niceMax,
  peakOf,
  points,
  xOf,
  xTickIndexes,
  yOf,
} from "./geometry";

// BACKLOG-0284 / ADR-0108: the house chart's numbers.

describe("niceMax: the y axis tops out at 1, 2 or 5 × 10ⁿ", () => {
  it.each([
    [0, 1],
    [0.4, 0.5],
    [1, 1],
    [3, 5],
    [7, 10],
    [11, 20],
    [38, 50],
    [241, 500],
    [1000, 1000],
    [1001, 2000],
    [2878, 5000],
  ])("peak %s → %s", (peak, top) => {
    expect(niceMax(peak)).toBe(top);
  });
});

describe("the scale is zero-based and honest", () => {
  const f = FRAMES.block;
  it("0 sits on the baseline and the max at the top", () => {
    expect(yOf(f, 0, 50)).toBe(f.baseline);
    expect(yOf(f, 50, 50)).toBe(f.top);
    expect(yOf(f, 25, 50)).toBe((f.baseline + f.top) / 2);
  });
  it("a shared max draws a smaller series lower, not stretched to the top", () => {
    const small = points(f, [0, 10], 2, 100);
    const alone = points(f, [0, 10], 2, niceMax(peakOf([0, 10])));
    expect(small[1].y).toBeGreaterThan(alone[1].y!);
    expect(alone[1].y).toBe(f.top);
  });
});

describe("time is shared and evenly spaced", () => {
  const f = FRAMES.block;
  it("bucket i of n sits at the same x however many are drawn (Today stops early)", () => {
    const today = points(f, Array(20).fill(1), 24, 1);
    expect(today).toHaveLength(20);
    expect(today[19].x).toBeCloseTo(f.left + (19 / 23) * (f.right - f.left), 2);
    expect(xOf(f, 0, 7)).toBe(f.left);
    expect(xOf(f, 6, 7)).toBe(f.right);
  });
});

describe("null is not zero (D-12)", () => {
  const f = FRAMES.mini;
  it("a null breaks the line with a fresh M; a zero is drawn on the baseline", () => {
    const gap = linePath(points(f, [4, null, 4], 3, 5));
    const zero = linePath(points(f, [4, 0, 4], 3, 5));
    expect(gap.match(/M/g)).toHaveLength(2);
    expect(zero.match(/M/g)).toHaveLength(1);
    expect(zero).toContain(`L${xOf(f, 1, 3)} ${f.baseline}`);
  });
  it("a lone reading is still drawn (a zero-length round-capped subpath)", () => {
    const d = linePath(points(f, [3], 1, 5));
    expect(d).toMatch(/^M[\d.]+ [\d.]+L[\d.]+ [\d.]+$/);
  });
  it("draws nothing for an empty or all-null series", () => {
    expect(linePath(points(f, [], 7, 1))).toBe("");
    expect(lastPoint(points(f, [null, null], 2, 1), [null, null])).toBeNull();
  });
  it("the latest point is the last covered one, with its value", () => {
    const vals = [1, 2, 4, null];
    expect(lastPoint(points(f, vals, 4, 5), vals)?.value).toBe(4);
  });
});

describe("minimal ticks: the period's ends plus regular steps", () => {
  it("Today: every 6 hours and the last hour", () => {
    expect(xTickIndexes(24, "hour")).toEqual([0, 6, 12, 18, 23]);
  });
  it("a week: every day", () => {
    expect(xTickIndexes(7, "day")).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });
  it("30 days: every 7th back from today, and the first day without crowding it", () => {
    expect(xTickIndexes(30, "day")).toEqual([0, 8, 15, 22, 29]);
    expect(xTickIndexes(31, "day")).toEqual([0, 9, 16, 23, 30]);
  });
});

describe("the shape is fixed (aspect invariance)", () => {
  it("each size is one viewBox; the path is the same numbers at any container width", () => {
    const vals = [3, 9, 4, 12, 7];
    const a = linePath(points(FRAMES.block, vals, 5, niceMax(peakOf(vals))));
    const b = linePath(points(FRAMES.block, vals, 5, niceMax(peakOf(vals))));
    expect(a).toBe(b);
    expect(FRAMES.block.w / FRAMES.block.h).toBeCloseTo(360 / 84, 5);
    expect(FRAMES.mini.w / FRAMES.mini.h).toBeCloseTo(120 / 28, 5);
  });
});
