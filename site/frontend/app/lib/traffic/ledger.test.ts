// BACKLOG-0265 S4 — the crawlability matrix's and the 404 ledger's pure logic (Jen's strategy
// §S4, Jony §3–§4, Madi §4.3). Every string a reader sees in those two views is derived here.

import { describe, expect, it } from "vitest";

import {
  CRAWL_COLUMNS,
  cellView,
  columnApplies,
  coverageDays,
  effectiveMode,
  gapSentences,
  gapText,
  parseAiMode,
  truncateMiddle,
  utcDaysAgo,
} from "./crawl";
import type { CrawlCell, CrawlMatrixResponse, CrawlRow } from "./ledger-types";
import { isPageShaped } from "./page-shape";
import { publishedPages, redirectSkipWords, validateSitePath } from "./redirect";
import type { CrawlColumn } from "./types";

const NOW = "2026-09-28T19:02:00Z";
const COLS: CrawlColumn[] = CRAWL_COLUMNS.map((c) => c.key);

function cell(column: CrawlColumn, last_fetch: string | null, extra: Partial<CrawlCell> = {}): CrawlCell {
  return {
    column,
    fetches: last_fetch ? 1 : 0,
    last_fetch,
    last_family: null,
    last_family_label: null,
    last_purpose: null,
    last_status: last_fetch ? 200 : null,
    non_200: false,
    ...extra,
  };
}

function row(path: string, fetched: Partial<Record<CrawlColumn, string>>, human = 0): CrawlRow {
  return { path, human_views: human, cells: COLS.map((c) => cell(c, fetched[c] ?? null)) };
}

function matrix(rows: CrawlRow[], extra: Partial<CrawlMatrixResponse> = {}): CrawlMatrixResponse {
  return {
    period: "30d",
    view: "answer",
    columns: COLS,
    rows,
    total_rows: rows.length,
    unlisted_fetched_paths: 0,
    ingest: {
      state: "current",
      reason: null,
      finalized_through: NOW,
      gap_detected: false,
      taxonomy_version: "t",
      behind_hours: 0,
    },
    // Madi §4.2: Perplexity has no training agent; every AI column has an answer agent.
    answer_columns: ["google", "openai", "anthropic", "perplexity", "amazon", "other_ai"],
    training_columns: ["openai", "anthropic", "amazon", "other_ai"],
    ...extra,
  };
}

describe("never-fetched pages (red first: the finding is the empty cell)", () => {
  const never = row("/journal", {}, 12);
  const m = matrix([never]);

  it("a published page nobody fetched keeps its row, with every applicable cell blank", () => {
    const views = CRAWL_COLUMNS.map((c) =>
      cellView(c, never.cells[COLS.indexOf(c.key)], columnApplies(c, "answer", m), "answer", NOW),
    );
    expect(views.map((v) => v.short)).toEqual(Array(8).fill(""));
    expect(views[5].text).toBe("Perplexity, not in 30 days");
  });

  it("says so once for the whole row rather than eight times", () => {
    const gaps = gapSentences([never], new Map([["/journal", "Journal"]]), m, "answer", {});
    expect(gaps.map(gapText)).toEqual(["No search engine or AI has fetched Journal (/journal) in 30 days."]);
  });
});

describe("cell encoding (Jony §3.2, §3.6; text only since 0363)", () => {
  const google = CRAWL_COLUMNS[0];
  const perplexity = CRAWL_COLUMNS[5];

  it("counts whole UTC days, so late last night is yesterday", () => {
    expect(utcDaysAgo("2026-09-28T00:10:00Z", NOW)).toBe(0);
    expect(utcDaysAgo("2026-09-27T23:59:00Z", NOW)).toBe(1);
    expect(utcDaysAgo("2026-09-25T12:00:00Z", NOW)).toBe(3);
  });

  it("shows the day count as words (text only, 0363): today, Nd up to 30, blank after", () => {
    const at = (d: number) => new Date(Date.parse(NOW) - d * 86_400_000).toISOString();
    const r = (d: number) => cellView(google, cell("google", at(d)), true, "answer", NOW).short;
    expect([0, 1, 2, 7, 8, 30, 31].map(r)).toEqual(["today", "1d", "2d", "7d", "8d", "30d", ""]);
  });

  it("reads like 'Googlebot, 3 days ago, answered 200' — with the column's name until the API names the agent", () => {
    const v = cellView(google, cell("google", "2026-09-25T08:00:00Z"), true, "answer", NOW);
    expect(v.text).toBe("Google, 3 days ago, answered 200");
    expect(v.short).toBe("3d");
  });

  it("names the agent itself when the API sends its label (C-27 last_family_label)", () => {
    const v = cellView(
      perplexity,
      cell("perplexity", "2026-09-25T08:00:00Z", {
        last_family: "perplexity.user",
        last_family_label: "Perplexity-User",
        last_purpose: "on_request",
      }),
      true,
      "answer",
      NOW,
    );
    expect(v.text).toBe("Perplexity-User, 3 days ago, fetched for an answer, answered 200");
  });

  it("says what an AI fetch was for (Madi M-3), and never 'cited'", () => {
    const onRequest = cellView(
      perplexity,
      cell("perplexity", "2026-09-28T04:00:00Z", {
        last_purpose: "on_request",
        last_status: 404,
        non_200: true,
      }),
      true,
      "answer",
      NOW,
    );
    expect(onRequest.text).toBe("Perplexity, today, fetched for an answer, answered 404");
    expect(onRequest.short).toBe("today!");
    const index = cellView(
      perplexity,
      cell("perplexity", NOW, { last_purpose: "index" }),
      true,
      "answer",
      NOW,
    );
    expect(index.text).toContain("indexed for answers");
    expect(`${onRequest.text} ${index.text}`.toLowerCase()).not.toContain("cited");
  });

  it("a column with no agent of the chosen kind reads '–', never a blank", () => {
    const m = matrix([]);
    expect(columnApplies(perplexity, "training", m)).toBe(false);
    expect(columnApplies(perplexity, "answer", m)).toBe(true);
    const v = cellView(perplexity, cell("perplexity", null), false, "training", NOW);
    expect(v).toEqual({ short: "–", text: "Perplexity, no training crawler" });
  });

  it("the search columns always apply; the toggle is for the AI columns only (Madi §4.3)", () => {
    const m = matrix([], { training_columns: ["openai"] });
    expect(columnApplies(google, "training", m)).toBe(true);
  });

  it("does not guess which families lack an agent when the API didn't say", () => {
    const m = matrix([], { training_columns: undefined, answer_columns: undefined });
    expect(CRAWL_COLUMNS.every((c) => columnApplies(c, "training", m))).toBe(true);
  });
});

describe("gap callout (Jony §3.5, D-32)", () => {
  const titles = new Map([
    ["/", "Home"],
    ["/shop/rockstar-woman", "Rockstar Woman"],
  ]);
  const all = Object.fromEntries(COLS.map((c) => [c, NOW])) as Record<CrawlColumn, string>;
  const home = row("/", all, 900);
  const { perplexity: _p, bing: _b, ...woman } = all;
  const shop = row("/shop/rockstar-woman", woman, 50);

  it("ranks by the page's human views and names each blank, applicable cell", () => {
    const gaps = gapSentences([home, shop], titles, matrix([home, shop]), "answer", {});
    expect(gaps.map(gapText)).toEqual([
      "Bing hasn't fetched Rockstar Woman (/shop/rockstar-woman) in 30 days.",
      "Perplexity hasn't fetched Rockstar Woman (/shop/rockstar-woman) for an answer in 30 days.",
    ]);
  });

  it("uses the training words in training mode, and skips cells that can't apply", () => {
    const m = matrix([shop], { view: "training" });
    const gaps = gapSentences([shop], titles, m, "training", {});
    expect(gaps.map(gapText)).toEqual([
      "Bing hasn't fetched Rockstar Woman (/shop/rockstar-woman) in 30 days.",
    ]);
    const other = row("/x", { google: NOW, bing: NOW, apple: NOW, openai: NOW, anthropic: NOW, amazon: NOW });
    expect(gapSentences([other], new Map(), m, "training", {}).map(gapText)).toEqual([
      "None of the AI agents grouped under Other AI has read /x to learn from it in 30 days.",
    ]);
  });

  it("with the Search engines filter, counts search gaps only", () => {
    const gaps = gapSentences([shop], titles, matrix([shop]), "answer", { searchOnly: true });
    expect(gaps.map((g) => g.column)).toEqual(["bing"]);
  });

  it("never says '30 days' about a record that is younger than that", () => {
    const never = row("/journal", {});
    const gaps = gapSentences([never], new Map(), matrix([never]), "answer", { since: "Sep 26" });
    expect(gapText(gaps[0])).toBe("No search engine or AI has fetched /journal since Sep 26.");
    expect(coverageDays("2026-09-26T13:00:00Z", NOW)).toBe(3);
    expect(coverageDays("2026-08-01T00:00:00Z", NOW)).toBeNull();
    expect(coverageDays(null, NOW)).toBeNull();
  });
});

describe("toggle and filter (D-28, §2.8)", () => {
  it("defaults to answer fetches and reads the URL", () => {
    expect(parseAiMode(new URLSearchParams(""))).toBe("answer");
    expect(parseAiMode(new URLSearchParams("ai=training"))).toBe("training");
    expect(parseAiMode(new URLSearchParams("ai=<script>"))).toBe("answer");
  });

  it("forces the toggle for the two AI classes and leaves it alone otherwise", () => {
    expect(effectiveMode("training", "ai_answer")).toEqual({ mode: "answer", forced: true });
    expect(effectiveMode("answer", "ai_training")).toEqual({ mode: "training", forced: true });
    expect(effectiveMode("training", "broken")).toEqual({ mode: "training", forced: false });
  });

  it("truncates a long path in the middle, keeping the start and the slug end", () => {
    expect(truncateMiddle("/shop/rockstar-blends-for-women-woman", 22)).toBe("/shop/rocks…omen-woman");
    expect(truncateMiddle("/short", 22)).toBe("/short");
  });
});

describe("redirect-prefill (Orly M-5; Jen §S4)", () => {
  it("mirrors the backend's site-path validator (schemas/redirects.py)", () => {
    expect(validateSitePath("/old-shop/")).toEqual({ ok: true, path: "/old-shop" });
    expect(validateSitePath(" /x ")).toEqual({ ok: true, path: "/x" });
    for (const bad of [
      "//evil.example/x",
      "/\\evil.example",
      "javascript:alert(1)",
      "https://e.x/",
      "/a b",
      "/a\r\nb",
      "",
    ]) {
      expect(validateSitePath(bad).ok, bad).toBe(false);
    }
  });

  it("offers a redirect only for page-shaped paths; a file needs a file", () => {
    expect(isPageShaped("/old-shop")).toBe(true);
    expect(isPageShaped("/journal/2024/some.post-title/")).toBe(true);
    expect(isPageShaped("/favicon.ico")).toBe(false);
    expect(isPageShaped("/docs/x.pdf")).toBe(false);
    expect(isPageShaped("/wp-login.php")).toBe(false);
  });

  it("the pre-filled FROM of every ledger row passes the validator it will meet", () => {
    for (const p of ["/old-shop", "/shop/rockstar-woman/", "/%2F%2Fevil.example"]) {
      expect(validateSitePath(p).ok, p).toBe(true);
    }
  });

  it("turns each skip reason into human words (§9.7), never the raw code", () => {
    expect(redirectSkipWords("self-redirect", "/a", "/a")).toBe(
      "That's the same address. Choose a different page.",
    );
    expect(redirectSkipWords("chain: new_path is itself a redirected old_path", "/a", "/b")).toBe(
      "/b already redirects somewhere else. Send /a straight to the final page instead.",
    );
    expect(redirectSkipWords("old_path collides with a live page", "/a", "/b")).toBe(
      "/a is a live page now, so there's nothing to redirect.",
    );
    expect(redirectSkipWords("chain: an existing rule's new_path targets this old_path", "/a", "/b")).toBe(
      "Another old address already redirects to /a, and a redirect can't lead to another redirect.",
    );
    expect(redirectSkipWords("something new", "/a", "/b")).toBe("The server didn't add it: something new.");
  });

  it("builds the published page list with each page's real address", () => {
    const pages = publishedPages([
      { slug: "home", title: "Home", is_home: true, parent_slug: null },
      { slug: "rockstar-woman", title: "Rockstar Woman", is_home: false, parent_slug: "shop" },
      { slug: "journal", title: "Journal", is_home: false, parent_slug: null },
      { nonsense: true },
    ]);
    expect(pages).toEqual([
      { path: "/", title: "Home" },
      { path: "/shop/rockstar-woman", title: "Rockstar Woman" },
      { path: "/journal", title: "Journal" },
    ]);
  });
});
