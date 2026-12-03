// BLOCKS-07 — contextual upload guidance (pure model tests).
//
// Level: unit (pure). A context in, a number/string out — no DOM, no browser, no
// shared mutable state (PQ-7). The RENDERED guidance (visible DOM text, the
// aria-describedby association, AA contrast) is proven on the real upload surface
// in the e2e (PP-14, §4 of the test contract); THIS proves the model those surfaces
// read is airtight: three contexts → three distinct §9-traceable numbers (AC-2),
// the copy names the WHY (AC-5), the below-min predicate + honest copy never
// promise an upscale (AC-3 frontend half), and every recommendation stays well
// under the decode cap (AC-4).

import { describe, expect, it } from "vitest";

import {
  type UploadContext,
  recommendedMinWidth,
  recommendedSizeHint,
  isBelowRecommended,
  softRenderNotice,
} from "./upload-guidance";

// ── AC-2 · contextual recommendation — three contexts, three correct numbers ──

describe("AC-2 recommendedMinWidth — contextual to use", () => {
  it.each<[UploadContext | undefined, number]>([
    ["image-block", 2160], // ×2 of the 1080 image-rich cap (§9)
    ["section-float", 1200], // ×2 of the 600 desktop float (§9)
    ["general", 1800], // ×2 of the 900 content serve (§9)
    [undefined, 1800], // no context → the general default
  ])("context %s → %dpx", (context, expected) => {
    expect(recommendedMinWidth(context)).toBe(expected);
  });

  it("traces to §9, not magic: 2×1080, 2×600, 2×900", () => {
    expect(recommendedMinWidth("image-block")).toBe(2 * 1080);
    expect(recommendedMinWidth("section-float")).toBe(2 * 600);
    expect(recommendedMinWidth("general")).toBe(2 * 900);
  });

  it("the three contexts yield three DIFFERENT, correct recommendations (Set size 3)", () => {
    const ib = recommendedMinWidth("image-block");
    const sf = recommendedMinWidth("section-float");
    const gen = recommendedMinWidth("general");
    expect(new Set([ib, sf, gen]).size).toBe(3); // {2160, 1800, 1200}
    expect(ib).toBeGreaterThan(gen); // full-width is the most demanding
    expect(gen).toBeGreaterThan(sf); // general content > a small float
  });
});

// ── AC-5 · visible-voice copy — names the WHY, help not jargon ─────────────────

describe("AC-5 recommendedSizeHint — names the why", () => {
  it("the image-block hint states the number AND the ×2 reason", () => {
    const hint = recommendedSizeHint("image-block");
    expect(hint).toMatch(/2160px/);
    expect(hint).toMatch(/crisp|sharp/i);
    expect(hint).toMatch(/×2|2×|x2/i); // names the retina reason
    expect(hint).toMatch(/1080/); // names the cap it's drawn at
  });

  it("each context's hint contains its own recommended number (the wiring contract)", () => {
    expect(recommendedSizeHint("image-block")).toContain("2160");
    expect(recommendedSizeHint("section-float")).toContain("1200");
    expect(recommendedSizeHint("general")).toContain("1800");
  });

  it("reads as help, not a scold (no demand/forbid language)", () => {
    for (const c of ["image-block", "section-float", "general"] as const) {
      const hint = recommendedSizeHint(c);
      expect(hint).not.toMatch(/must|required|error|invalid|forbidden/i);
    }
  });
});

// ── AC-3 · no silent upscale (frontend half) — honest below-min copy ───────────

describe("AC-3 isBelowRecommended — the below-min predicate", () => {
  it("flags a source below the context minimum", () => {
    expect(isBelowRecommended(800, "image-block")).toBe(true); // 800 < 2160
    expect(isBelowRecommended(800, "section-float")).toBe(true); // 800 < 1200
  });

  it("a 1500px source is below the image-block (2160) but NOT the float (1200) minimum", () => {
    expect(isBelowRecommended(1500, "image-block")).toBe(true);
    expect(isBelowRecommended(1500, "section-float")).toBe(false);
  });

  it("a source at/above the minimum is NOT flagged", () => {
    expect(isBelowRecommended(2160, "image-block")).toBe(false);
    expect(isBelowRecommended(3000, "image-block")).toBe(false);
    expect(isBelowRecommended(1200, "section-float")).toBe(false);
    expect(isBelowRecommended(1800, "general")).toBe(false);
  });

  it("an unknown / non-positive width never warns (we only warn on a known-small source)", () => {
    expect(isBelowRecommended(undefined, "image-block")).toBe(false);
    expect(isBelowRecommended(0, "image-block")).toBe(false);
    expect(isBelowRecommended(-1, "image-block")).toBe(false);
  });
});

describe("AC-3 softRenderNotice — honest, never a fabricated-crispness promise", () => {
  it("tells the author the image MAY render soft (help, not a scold)", () => {
    const notice = softRenderNotice("image-block");
    expect(notice).toMatch(/soft|won't be as (crisp|sharp)/i);
    expect(notice).toMatch(/2160px/); // names the minimum it's below
  });

  it("NEVER promises an enlarge / auto-fix / fabricated crispness (the PQ-5 negative-assert)", () => {
    // The load-bearing honesty assert: no copy may PROMISE the system will upscale,
    // enlarge, auto-sharpen, or otherwise fake the missing pixels. (A DISCLAIMER —
    // "we never enlarge it" — is the honest opposite and is asserted separately
    // below; the regex below catches promissory phrasing, not the disclaimer.)
    for (const c of ["image-block", "section-float", "general"] as const) {
      const notice = softRenderNotice(c);
      expect(notice).not.toMatch(/upscal|auto-?(fix|sharpen|enhance|improve)/i);
      expect(notice).not.toMatch(/we'?ll (make it|enlarge|fix|sharpen)/i);
      expect(notice).not.toMatch(/(fill in|stretch it up|blow it up) (the )?(missing )?pixels?/i);
      // No bare promise to enlarge — only the negated disclaimer ("never enlarge")
      // is permitted (asserted below).
      expect(notice).not.toMatch(/\bwe (will|can) enlarge\b/i);
    }
  });

  it("the image-block notice explicitly disclaims enlargement (states we never enlarge)", () => {
    expect(softRenderNotice("image-block")).toMatch(/never enlarge/i);
  });
});

// ── AC-4 · the guidance stays under the GALLERY-02 50M-px decode cap ───────────

describe("AC-4 guidance respects the 50M-px decode cap", () => {
  const MAX_DECODE_PIXELS = 50_000_000; // GALLERY-02's cap (mirrored here, not moved)

  it("every recommendation is far below any width that approaches the decode cap", () => {
    // The recommendation is a MINIMUM width; even at a very wide 21:9 aspect a
    // 2160px-wide image is ~9.3M px — comfortably under 50M. Assert the advised
    // width, squared at a generous-square aspect, stays well under the cap.
    for (const c of ["image-block", "section-float", "general"] as const) {
      const w = recommendedMinWidth(c);
      // a pathological square (height === width) is the worst case for the bound
      expect(w * w).toBeLessThan(MAX_DECODE_PIXELS);
    }
  });
});
