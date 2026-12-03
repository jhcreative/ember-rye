// Test fixture for BACKLOG-0265 S5: an October 2026 statement shaped like S2's close
// (core/traffic/close.py) — twelve classes, September as closed, one forward adjustment
// (+113 AI answer fetches under a new classification), a daily series. Imported only by tests.

import type { StatementBody, StatementClassLine } from "./statement-types";
import type { TrafficClass } from "./types";

export const ORDER: TrafficClass[] = [
  "people_pages",
  "people_assets",
  "search",
  "ai_answer",
  "ai_training",
  "commerce",
  "broken",
  "scanners",
  "seo_tools",
  "other_automation",
  "ops_checks",
  "unclassified",
];
const THIS: Record<TrafficClass, number> = {
  people_pages: 31_204,
  people_assets: 22_016,
  search: 3_210,
  ai_answer: 4_112,
  ai_training: 2_088,
  commerce: 310,
  broken: 12,
  scanners: 20_950,
  seo_tools: 8_101,
  other_automation: 3_020,
  ops_checks: 1_300,
  unclassified: 8,
};
const LAST: Record<TrafficClass, number> = {
  ...THIS,
  people_pages: 28_977,
  people_assets: 21_400,
  ai_answer: 3_902,
  broken: 19,
};

export function line(k: TrafficClass, last: number | null = LAST[k]): StatementClassLine {
  return { class_id: k, label: k, this_month: THIS[k], last_month: last, change_pct: null };
}

export function october(over: Partial<StatementBody> = {}): StatementBody {
  const totals = ORDER.map((k) => line(k));
  return {
    month: "2026-10",
    period_start: "2026-10-01T00:00:00Z",
    period_end: "2026-11-01T00:00:00Z",
    timezone: "UTC",
    closed_at: "2026-11-01T00:14:09Z",
    taxonomy_version: "2026.10.12-2",
    coverage: {
      first_line: "2026-10-01T00:00:00Z",
      last_line: "2026-11-01T00:00:00Z",
      gap_hours: 0,
      complete: true,
    },
    total_requests: totals.reduce((a, t) => a + t.this_month, 0),
    totals,
    uniques: { people_visitor_days: 9_120, floor: false, gap_days: 0 },
    people_visitors_daily_avg: 294.2,
    beacon_pageviews: 11_002,
    top_pages: [
      { path: "/shop/rockstar-woman", count: 4_210 },
      { path: "/", count: 3_990 },
    ],
    top_answer_fetched: [
      {
        path: "/science/cbd",
        column: "perplexity",
        family: "perplexity.user",
        purpose: "on_request",
        count: 90,
      },
      { path: "/science/cbd", column: "openai", family: "openai.search", purpose: "index", count: 40 },
      { path: "/", column: "anthropic", family: "anthropic.user", purpose: "on_request", count: 100 },
    ],
    crawl_gaps: [
      { path: "/about", columns_missing: ["bing", "apple", "amazon"] },
      {
        path: "/new-page",
        columns_missing: [
          "google",
          "bing",
          "apple",
          "openai",
          "anthropic",
          "perplexity",
          "amazon",
          "other_ai",
        ],
      },
    ],
    broken: [
      {
        path: "/old-shop",
        count: 9,
        top_referrer: "https://news.example",
        referrer_kind: "external",
        first_seen: "2026-10-02T00:00:00Z",
        last_seen: "2026-10-30T00:00:00Z",
        redirect_exists: false,
      },
    ],
    adjustments: [
      {
        month: "2026-09",
        taxonomy_from: "2026.09.28-1",
        taxonomy_to: "2026.10.12-2",
        class_id: "ai_answer",
        delta: 113,
        reason:
          "2026-09 re-read from the server record under taxonomy 2026.10.12-2 (closed under 2026.09.28-1): AI fetching for an answer +113.",
      },
    ],
    methodology: ["Taxonomy version 2026.10.12-2.", "Days and months are UTC."],
    daily: ORDER.map((k) => ({ class_id: k, counts: Array.from({ length: 31 }, (_, i) => (i % 5) + 1) })),
    ...over,
  };
}
