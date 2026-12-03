// Weights truth-pin for the optimization score (blog-score.ts) — BLOG-13 AC-13.06 /
// AC-11.02. blog-score.test.ts already proves each check flips pass/fail and that the score is
// earned÷applicable×100; what it does NOT pin is that the SHIPPED weights equal the ones Madi
// signed in the catalog (docs/prd/stories/BLOG-11-check-catalog.md). A silent weight edit would
// change every author's number while every existing test stayed green — this catches that.
//
// The table below is transcribed from the catalog's SEO (Σ55) + AEO (Σ45) tables. If the code
// and the catalog diverge, THIS test fails and forces the Madi⇄Cesar reconciliation the catalog
// calls for, rather than letting the number drift unnoticed.

import { describe, expect, it } from "vitest";

import { checks, emptyScoreInput, type CheckGroup } from "./blog-score";

// id → { group, weight } exactly as signed in BLOG-11-check-catalog.md.
const CATALOG: Record<string, { group: CheckGroup; weight: number }> = {
  // SEO (weight 55)
  "title-present": { group: "seo", weight: 10 },
  "title-length": { group: "seo", weight: 5 },
  "meta-present": { group: "seo", weight: 10 },
  "meta-length": { group: "seo", weight: 5 },
  "has-h2": { group: "seo", weight: 8 },
  "heading-order": { group: "seo", weight: 4 },
  "images-alt": { group: "seo", weight: 7 },
  "internal-link": { group: "seo", weight: 3 },
  "slug-quality": { group: "seo", weight: 3 },
  // AEO (weight 45) — the house edge
  "focus-term": { group: "aeo", weight: 8 },
  "question-shape": { group: "aeo", weight: 10 },
  "answer-opening": { group: "aeo", weight: 12 },
  "scannable": { group: "aeo", weight: 8 },
  "hero-image": { group: "aeo", weight: 7 },
};

describe("weights match the signed catalog (AC-13.06 / AC-11.02)", () => {
  // Every check emits its `weight` regardless of status — even an `na` row carries it — so the
  // empty draft (all 14 checks present) is enough to read the shipped weight of each.
  const results = checks(emptyScoreInput());

  it("every emitted check carries the catalog's group + weight, and vice versa", () => {
    const emitted = Object.fromEntries(
      results.map((r) => [r.id, { group: r.group, weight: r.weight }]),
    );
    expect(emitted).toEqual(CATALOG);
  });

  it("the catalog weights sum to 100 (SEO 55 + AEO 45)", () => {
    const rows = Object.values(CATALOG);
    const total = rows.reduce((n, r) => n + r.weight, 0);
    const seo = rows.filter((r) => r.group === "seo").reduce((n, r) => n + r.weight, 0);
    const aeo = rows.filter((r) => r.group === "aeo").reduce((n, r) => n + r.weight, 0);
    expect(total).toBe(100);
    expect(seo).toBe(55);
    expect(aeo).toBe(45);
  });

  it("the SHIPPED checks sum to the same 100 across the two groups", () => {
    const shipped = results.reduce((n, r) => n + r.weight, 0);
    expect(shipped).toBe(100);
  });
});
