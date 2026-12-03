import { describe, expect, it } from "vitest";

import { brandTheme, contrastRatio, TAILOR_BRAND_DEFAULTS } from "./contrast";

const ACCESSIBLE_BLUE = "#0066cc";
const NEUTRAL_INK = "#333333";

// HERO-01 Part A — the brand-colour engine. These guard the WCAG invariants the
// backend also enforces (core/contrast.py is a mirror of contrast.ts); the AC-9
// numbers are asserted in both suites so the two homes can't silently diverge.
describe("contrastRatio — WCAG-complete default palette (AC-9)", () => {
  const { primary, background, text } = TAILOR_BRAND_DEFAULTS;
  it("body slate on cream clears AA 4.5 (≈6.11)", () => {
    expect(contrastRatio(text, background)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(text, background)).toBeCloseTo(6.11, 1);
  });
  it("navy heading on cream clears AA (≈13.24)", () => {
    expect(contrastRatio(primary, background)).toBeCloseTo(13.24, 1);
  });
  it("neutral ink on cream clears AA (≈11.50)", () => {
    expect(contrastRatio(NEUTRAL_INK, background)).toBeCloseTo(11.5, 1);
  });
  it("link-blue on cream clears AA (≈5.07)", () => {
    expect(contrastRatio(ACCESSIBLE_BLUE, background)).toBeCloseTo(5.07, 1);
  });
});

describe("brandTheme — three adaptive decisions", () => {
  it("default palette: navy headings, navy primary fill, slate body, cognac accent", () => {
    const t = brandTheme(TAILOR_BRAND_DEFAULTS);
    expect(t.background).toBe("#F7F4ED");
    expect(t.text).toBe("#585C64"); // body = slate verbatim
    expect(t.heading).toBe("#1E2A38"); // navy reads on cream → headings are navy
    expect(t.brandSecondary).toBe("#B06B3C"); // cognac carried as the raw accent
    expect(t.solidBg).toBe("#1E2A38"); // navy fill clears AA with white label
    expect(t.linkColor).toBe("#1E2A38"); // navy reads on cream → links navy
    expect(t.focusRing).toBe("#1E2A38");
    expect(t.quoteOverlay).toBe("#1E2A38"); // navy carries white → the mask IS the primary
  });

  it("too-pale primary: headings fall back to neutral ink, fills to link-blue", () => {
    // A pale primary that fails AA as text on cream and as a white-label fill.
    const t = brandTheme({ ...TAILOR_BRAND_DEFAULTS, primary: "#D9C8A0" });
    expect(t.heading).toBe(NEUTRAL_INK); // #333 reads on cream (11.5:1) → the neutral
    expect(t.linkColor).toBe(ACCESSIBLE_BLUE); // not ink — a link must not read as body
    expect(t.solidBg).toBe(ACCESSIBLE_BLUE); // pale fill → the safe blue
    expect(t.quoteOverlay).toBe(ACCESSIBLE_BLUE); // too pale to mask → Tailor blue fallback
  });

  it("dark ground: heading guaranteed AA — falls through #333 to the gated body text", () => {
    // A dark background where the body text is (gated) light. Navy fails AND #333
    // fails as text → the heading must use the body-text colour, never a sub-AA #333.
    const palette = { primary: "#1E2A38", secondary: "#B06B3C", background: "#1A1A1A", text: "#F0F0F0" };
    const t = brandTheme(palette);
    expect(contrastRatio("#333333", palette.background)).toBeLessThan(4.5); // #333 fails here
    expect(t.heading).toBe("#F0F0F0"); // → the gated body text (AA by construction)
    expect(contrastRatio(t.heading, palette.background)).toBeGreaterThanOrEqual(4.5);
  });

  it("cognac as the primary fill falls back to link-blue (4.19 < 4.5)", () => {
    // Confirms the documented default consequence: cognac can't carry a white
    // button label, so a cognac-filled control resolves to link-blue.
    const t = brandTheme({ ...TAILOR_BRAND_DEFAULTS, primary: "#B06B3C" });
    expect(t.solidBg).toBe(ACCESSIBLE_BLUE);
  });
});
