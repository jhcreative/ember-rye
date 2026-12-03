import { describe, expect, it } from "vitest";

import {
  COL_MIN,
  COL_MAX,
  boundaryBounds,
  rebalance,
  canDrag,
  equalThirds,
  fitWidths,
  type Widths,
  type Collapsed,
} from "./code-rebalance";

const none: Collapsed = { html: false, scss: false, js: false };

describe("boundaryBounds", () => {
  it("keeps both neighbors within [COL_MIN, COL_MAX]", () => {
    const w: Widths = { html: 300, scss: 300, js: 300 };
    const b = boundaryBounds(w, 0); // html|scss, total 600
    expect(b.min).toBe(Math.max(COL_MIN, 600 - COL_MAX)); // 600-650 → COL_MIN
    expect(b.max).toBe(Math.min(COL_MAX, 600 - COL_MIN)); // 600-44 = 556
  });
  it("never returns max below min", () => {
    const w: Widths = { html: COL_MIN, scss: COL_MIN, js: 300 };
    const b = boundaryBounds(w, 0); // total 88
    expect(b.max).toBeGreaterThanOrEqual(b.min);
  });
});

describe("rebalance", () => {
  it("conserves the pair's total and hands the difference across", () => {
    const w: Widths = { html: 300, scss: 300, js: 300 };
    const next = rebalance(w, 0, 360);
    expect(next.html).toBe(360);
    expect(next.scss).toBe(240); // 600 - 360
    expect(next.js).toBe(300); // untouched
    expect(next.html + next.scss).toBe(w.html + w.scss);
  });
  it("clamps nextLeft to the pairwise bounds (right can't go below COL_MIN)", () => {
    const w: Widths = { html: 300, scss: 300, js: 300 };
    const next = rebalance(w, 0, 5000);
    expect(next.scss).toBe(COL_MIN); // right pinned at min
    expect(next.html).toBe(600 - COL_MIN);
  });
  it("operates on the second boundary independently", () => {
    const w: Widths = { html: 300, scss: 300, js: 300 };
    const next = rebalance(w, 1, 200); // scss|js
    expect(next.scss).toBe(200);
    expect(next.js).toBe(400);
    expect(next.html).toBe(300);
  });
});

describe("canDrag", () => {
  it("is true only when both neighbors are expanded", () => {
    expect(canDrag(none, 0)).toBe(true);
    expect(canDrag({ ...none, html: true }, 0)).toBe(false); // left collapsed
    expect(canDrag({ ...none, scss: true }, 0)).toBe(false); // shared neighbor collapsed
    expect(canDrag({ ...none, scss: true }, 1)).toBe(false);
    expect(canDrag({ ...none, html: true }, 1)).toBe(true); // unrelated collapse
  });
});

describe("equalThirds", () => {
  it("splits the inner room three ways, clamped", () => {
    const w = equalThirds(948); // (948 - 48)/3 = 300: two 24px dividers (PQ-25)
    expect(w).toEqual({ html: 300, scss: 300, js: 300 });
  });
  it("clamps each third to COL_MAX on an ultra-wide row", () => {
    const w = equalThirds(6000);
    expect(w.html).toBe(COL_MAX);
  });
});

describe("fitWidths", () => {
  it("expanded columns sum to the inner width exactly", () => {
    const w: Widths = { html: 300, scss: 300, js: 300 };
    const fit = fitWidths(w, none, 948); // inner 900
    expect(fit.html + fit.scss + fit.js).toBe(900);
  });
  it("pins a collapsed column to COL_MIN and gives its room to the expanded ones", () => {
    const w: Widths = { html: 300, scss: 300, js: 300 };
    const fit = fitWidths(w, { ...none, js: true }, 948); // inner 900, js pinned 44
    expect(fit.js).toBe(COL_MIN);
    expect(fit.html + fit.scss).toBe(900 - COL_MIN);
  });
  it("all collapsed → every column at COL_MIN", () => {
    const w: Widths = { html: 300, scss: 300, js: 300 };
    const fit = fitWidths(w, { html: true, scss: true, js: true }, 948);
    expect(fit).toEqual({ html: COL_MIN, scss: COL_MIN, js: COL_MIN });
  });
});
