import { describe, expect, it } from "vitest";

import { analyticsSummaryLine } from "./analytics-summary-line";

describe("analyticsSummaryLine — the Commerce tab's plain-text visitor count (GA-06)", () => {
  it("reads honestly while the fetch is in flight", () => {
    expect(analyticsSummaryLine({ kind: "loading" })).toBe("Loading visitor count…");
  });

  it("reads honestly when the fetch failed — never silence, never a fabricated zero", () => {
    expect(analyticsSummaryLine({ kind: "error" })).toBe("Visitor count unavailable right now.");
  });

  it("states a real zero plainly rather than hiding the line on a brand-new instance", () => {
    expect(analyticsSummaryLine({ kind: "loaded", totalPageviews: 0 })).toBe(
      "0 pageviews recorded.",
    );
  });

  it("singularizes exactly one pageview", () => {
    expect(analyticsSummaryLine({ kind: "loaded", totalPageviews: 1 })).toBe(
      "1 pageview recorded.",
    );
  });

  it("pluralizes and thousands-separates a real count", () => {
    expect(analyticsSummaryLine({ kind: "loaded", totalPageviews: 12345 })).toBe(
      "12,345 pageviews recorded.",
    );
  });
});
