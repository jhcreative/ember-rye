import { describe, expect, it } from "vitest";

import { NO_FIT, countSubChars, fitSubline } from "./site-name-lockup";

// The lockup fit (John, 2026-08-01). The load-bearing property is SCALE INVARIANCE: the
// hero's name resizes continuously as the reader scrolls, so a fit that only holds at the
// size it was measured at would be wrong at every other scroll position — and would have to
// be recomputed every frame to keep up. Everything else here is the edges of that.

describe("fitSubline — the sub-line spans the name's width", () => {
  it("tracks a narrow sub-line out to meet both edges", () => {
    // name 260px, sub 200px at 20px → 60px to distribute over 9 gaps = 6.667px = 0.333em
    const fit = fitSubline({ nameWidth: 260, subWidth: 200, subFontSize: 20, subChars: 10 });
    expect(fit.sizeScale).toBe(1);
    expect(fit.trackingEm).toBeCloseTo(60 / 9 / 20, 6);
  });

  it("the tracked line measures the name's width — the arithmetic closes", () => {
    const m = { nameWidth: 260, subWidth: 200, subFontSize: 20, subChars: 10 };
    const fit = fitSubline(m);
    // What the browser will draw: natural width + one gap per INTER-character position
    // (the trailing gap is cancelled by the renderer's negative end margin).
    const drawn = m.subWidth + fit.trackingEm * m.subFontSize * (m.subChars - 1);
    expect(drawn).toBeCloseTo(m.nameWidth, 6);
  });

  it("IS SCALE-INVARIANT — the same fit at every font-size", () => {
    // This is why the fit is measured once and holds through the hero's scroll
    // interpolation. Multiply every measurement by k; the ratios must not move.
    const base = { nameWidth: 260, subWidth: 200, subFontSize: 20, subChars: 10 };
    const at1 = fitSubline(base);
    for (const k of [0.25, 0.5, 2, 3.7, 11]) {
      const scaled = fitSubline({
        nameWidth: base.nameWidth * k,
        subWidth: base.subWidth * k,
        subFontSize: base.subFontSize * k,
        subChars: base.subChars,
      });
      expect(scaled.trackingEm).toBeCloseTo(at1.trackingEm, 10);
      expect(scaled.sizeScale).toBeCloseTo(at1.sizeScale, 10);
    }
  });

  it("scales a too-wide sub-line DOWN rather than crushing its letterforms", () => {
    // A sub a quarter wider than the name: scale it to fit, and no tightening is then
    // needed. Scaling is the first move because a smaller line is still the typeface as
    // drawn, whereas a tightened one is not.
    const fit = fitSubline({ nameWidth: 200, subWidth: 250, subFontSize: 20, subChars: 20 });
    expect(fit.sizeScale).toBeCloseTo(0.8, 6);
    expect(fit.trackingEm).toBeCloseTo(0, 6);
  });

  it("stops scaling at a legible floor, and accepts a small overhang instead", () => {
    // 10× too wide. Shrinking to fit would make the line unreadable, so the fit stops at
    // the floor and lets it overhang — an honest result rather than an illegible one.
    const fit = fitSubline({ nameWidth: 100, subWidth: 1000, subFontSize: 20, subChars: 40 });
    expect(fit.sizeScale).toBeGreaterThanOrEqual(0.6);
    // The remaining excess tightens only as far as the floor allows — never further.
    expect(fit.trackingEm).toBeGreaterThanOrEqual(-0.04);
  });

  it("refuses to blow a short sub-line apart to reach a long name's edges", () => {
    // Two characters under a very wide name would need a chasm between them; past the cap
    // the line stays a word and simply falls short. Legibility outranks the alignment.
    // The cap is 0.4em (tightened from 0.9 on 2026-08-01, "reduce the letter-spacing").
    const fit = fitSubline({ nameWidth: 900, subWidth: 40, subFontSize: 20, subChars: 3 });
    expect(fit.trackingEm).toBeLessThanOrEqual(0.4);
  });

  it("a fit that WOULD exceed the cap is capped, and stops short of the edges", () => {
    // The honest consequence of the cap, pinned: this line needs 0.555em to reach the name
    // and is allowed 0.4em, so it lands short rather than becoming a row of loose letters.
    const m = { nameWidth: 300, subWidth: 200, subFontSize: 20, subChars: 10 };
    const fit = fitSubline(m);
    expect(fit.trackingEm).toBe(0.4);
    const drawn = m.subWidth + fit.trackingEm * m.subFontSize * (m.subChars - 1);
    expect(drawn).toBeLessThan(m.nameWidth);
  });

  it("the sub never GROWS — scale is capped at 1", () => {
    const fit = fitSubline({ nameWidth: 500, subWidth: 100, subFontSize: 20, subChars: 8 });
    expect(fit.sizeScale).toBe(1);
  });

  it.each([
    ["a one-character sub (no gaps to track)", { nameWidth: 300, subWidth: 12, subFontSize: 20, subChars: 1 }],
    ["an unmeasured name", { nameWidth: 0, subWidth: 200, subFontSize: 20, subChars: 10 }],
    ["an unmeasured sub", { nameWidth: 300, subWidth: 0, subFontSize: 20, subChars: 10 }],
    ["a zero font-size", { nameWidth: 300, subWidth: 200, subFontSize: 0, subChars: 10 }],
    ["a NaN measurement", { nameWidth: NaN, subWidth: 200, subFontSize: 20, subChars: 10 }],
  ])("returns the identity fit for %s", (_label, m) => {
    // Before fonts load, in a zero-height container, or mid-teardown, measurements are
    // absent or nonsense. The line must render as authored rather than as a division by
    // zero — the fit is an ENHANCEMENT, so its failure mode is "no enhancement".
    expect(fitSubline(m)).toEqual(NO_FIT);
  });
});

describe("countSubChars — counts what the reader sees", () => {
  it("counts plain characters", () => {
    expect(countSubChars("supper club")).toBe(11);
  });

  it("ignores surrounding whitespace", () => {
    expect(countSubChars("  supper club  ")).toBe(11);
  });

  it("counts an astral character once, not twice", () => {
    // "𝔈" is one character the reader sees and one gap the browser tracks, but two UTF-16
    // units — `String.length` would say 2 and the line would be under-tracked.
    expect(countSubChars("𝔈")).toBe(1);
  });

  it("counts a combining accent as one grapheme", () => {
    expect(countSubChars("é")).toBe(1); // e + combining acute = one é
  });

  it("is 0 for an empty or blank line", () => {
    expect(countSubChars("")).toBe(0);
    expect(countSubChars("   ")).toBe(0);
  });
});
