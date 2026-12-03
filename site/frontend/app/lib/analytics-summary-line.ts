import type { AnalyticsSummaryState } from "./useAnalyticsSummary";

/**
 * The Commerce tab's visitor-count line, as plain text — GA-06's "X pageviews recorded", never
 * a stat-tile/metric-card (PQ-2, epic's explicit instruction). A pure formatter, not the hook
 * itself, so it gets a real unit test: this package's vitest is node-only with no jsdom, so a
 * `.test.ts` importing a component or a stateful hook fails to collect (see `format-bytes.ts`'s
 * own note on the same constraint).
 *
 * Honest per state (PQ-5) — loading and a failed fetch read differently from a real zero, and
 * a real zero says "0 pageviews recorded," not silence, so a brand-new instance doesn't look
 * broken.
 */
export function analyticsSummaryLine(state: AnalyticsSummaryState): string {
  switch (state.kind) {
    case "loading":
      return "Loading visitor count…";
    case "error":
      return "Visitor count unavailable right now.";
    case "loaded": {
      const n = state.totalPageviews;
      return `${n.toLocaleString()} pageview${n === 1 ? "" : "s"} recorded.`;
    }
  }
}
