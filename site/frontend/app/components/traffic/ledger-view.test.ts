// BACKLOG-0265 S4 — the crawl matrix, the 404 ledger, the explorer and "Add redirect", through
// renderToStaticMarkup (no DOM testing library in this tree, by design; Jen §S3/§S4). The
// components use a fetcher, so they render inside `createRoutesStub` (a data router) and the
// app's ToastProvider — the same providers the Workbench gives them.

import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "../primitives/Toast";
import { CrawlMatrix } from "./crawl/CrawlMatrix";
import { RequestExplorer } from "./explorer/RequestExplorer";
import { NotFoundLedger } from "./notfound/NotFoundLedger";
import { CRAWL_COLUMNS } from "../../lib/traffic/crawl";
import type { CrawlMatrixResponse, CrawlRow, NotFoundResponse } from "../../lib/traffic/ledger-types";
import type { CrawlColumn, TrafficClass } from "../../lib/traffic/types";
import { loader as crawlersLoader } from "../../routes/workbench.audience.crawlers";
import { action, loader, shouldRevalidate } from "../../routes/workbench.audience.not-found";

const NOW = "2026-09-28T19:02:00Z";
const INGEST = {
  state: "current" as const,
  reason: null,
  finalized_through: NOW,
  gap_detected: false,
  taxonomy_version: "t",
  behind_hours: 0,
};
const COLS = CRAWL_COLUMNS.map((c) => c.key);

function row(
  path: string,
  fetched: Partial<Record<CrawlColumn, string>>,
  extra: Partial<CrawlRow> = {},
): CrawlRow {
  return {
    path,
    human_views: 0,
    cells: COLS.map((column) => ({
      column,
      fetches: fetched[column] ? 1 : 0,
      last_fetch: fetched[column] ?? null,
      last_family: null,
      last_family_label: null,
      last_purpose: null,
      last_status: fetched[column] ? 200 : null,
      non_200: false,
    })),
    ...extra,
  };
}

function matrix(rows: CrawlRow[], view: "answer" | "training"): CrawlMatrixResponse {
  return {
    period: "30d",
    view,
    columns: COLS,
    rows,
    total_rows: rows.length,
    unlisted_fetched_paths: 0,
    ingest: INGEST,
    answer_columns: ["google", "openai", "anthropic", "perplexity", "amazon", "other_ai"],
    training_columns: ["openai", "anthropic", "amazon", "other_ai"],
  };
}

function inRouter(el: ReactElement): string {
  const Stub = createRoutesStub([{ path: "/", Component: () => createElement(ToastProvider, null, el) }]);
  return renderToStaticMarkup(createElement(Stub, { initialEntries: ["/"] }));
}

const home = row("/", Object.fromEntries(COLS.map((c) => [c, "2026-09-28T02:00:00Z"])));
const never = row("/journal", {});
const titles = new Map([
  ["/", "Home"],
  ["/journal", "Journal"],
]);

function renderMatrix(
  opts: { selected?: TrafficClass | null; chosen?: "answer" | "training"; coverage?: string } = {},
) {
  const ok = (view: "answer" | "training") => ({ ok: true as const, data: matrix([home, never], view) });
  return inRouter(
    createElement(CrawlMatrix, {
      answer: ok("answer"),
      training: ok("training"),
      titles,
      chosen: opts.chosen ?? "answer",
      onChoose: () => {},
      selected: opts.selected ?? null,
      now: NOW,
      coverageStart: opts.coverage ?? null,
      onRetry: () => {},
      busy: false,
    }),
  );
}

describe("crawl matrix markup (Jony §3, §8.3)", () => {
  it("is a real table — caption, column and row headers — never role=grid", () => {
    const html = renderMatrix();
    expect(html).toContain("<table");
    expect(html).not.toContain('role="grid"');
    expect(html).toContain(
      "<caption>Who fetched each page in the last 30 days: search engines and AI answer fetches. Source: server log.</caption>",
    );
    expect(html.match(/<th scope="col"/g)).toHaveLength(9);
    expect(html.match(/<th scope="row"/g)).toHaveLength(2);
  });

  it("keeps a never-fetched page as a row with blank cells that still carry their words", () => {
    const html = renderMatrix();
    const journal = html.slice(html.indexOf(">Journal<"));
    expect(journal).toContain("Google, not in 30 days");
    expect(journal).toContain("Perplexity, not in 30 days");
    expect(html).toContain("Google, today, answered 200");
    expect(html).toContain(
      "No search engine or AI has fetched <strong>Journal</strong> (/journal) in 30 days.",
    );
  });

  it("one bar: the AI toggle, then Gap analysis — and no text/marks toggle (John, 2026-10-02; 0363)", () => {
    const html = renderMatrix();
    expect(html).toContain('role="radiogroup"');
    const order = ["Answer fetches", "Gap analysis"].map((t) => html.indexOf(t));
    expect(order.every((i, k) => i >= 0 && (k === 0 || i > order[k - 1]))).toBe(true);
    // BACKLOG-0363 (John, 2026-10-05): "make 'text' the only view and get rid of 'marks' option
    // altogether" — no toggle, no T shortcut, nothing to announce.
    expect(html).not.toMatch(/Show as (text|marks)/);
    expect(html).not.toContain("aria-keyshortcuts");
    expect(html).not.toMatch(/Showing the map as/);
    // The window is still the region's name, for a screen reader; no eyebrow is shown.
    expect(html).toMatch(/<h2[^>]*class="[^"]*vh[^"]*"[^>]*>Who can find each page · Source: server log · Last 30 days/);
    // The gaps live in the closed side panel.
    expect(html).toMatch(/<dialog[^>]*aria-labelledby/);
    expect(html).not.toMatch(/<dialog[^>]* open/);
  });

  it("every cell shows its words, and there are no marks (0363)", () => {
    const html = renderMatrix();
    const table = html.slice(html.indexOf("<table"), html.indexOf("</table>"));
    // Home was fetched today by every column: eight visible "today"s, beside their full words.
    expect(table.match(/<span aria-hidden="true">today<\/span>/g)).toHaveLength(8);
    expect(table).toContain("Google, today, answered 200");
    // No 16×16 square, no non-OK corner, no recency bucket on the cell.
    expect(html).not.toMatch(/class="[^"]*\b_?(mark|recent|week|month|bad)(_[^"\s]*)?\b/);
    expect(table).not.toContain("data-recency");
    const training = renderMatrix({ chosen: "training" });
    expect(training).toMatch(/<span aria-hidden="true">–<\/span>/);
  });

  it("the key in Gap analysis explains the words, not marks (Madi, 0363)", () => {
    const html = renderMatrix();
    const key = html.slice(html.indexOf('aria-label="Key"'), html.indexOf("</ul>", html.indexOf('aria-label="Key"')));
    expect(key).toContain("today");
    expect(key).toContain("Fetched today");
    expect(key).toContain("3d");
    expect(key).toContain("Fetched 3 days ago");
    expect(key).toContain("Not in the last 30 days");
    expect(key).toContain("!");
    expect(key).toContain("wasn&#x27;t a working page");
    expect(key).toContain("–");
    expect(key).toContain("This company has no agent for this");
    expect(key).not.toMatch(/class="[^"]*\b_?(mark|recent|week|month|bad)/);
  });

  it("training mode: a family with no crawler of that kind reads '–' with a header caption", () => {
    const html = renderMatrix({ chosen: "training" });
    expect(html).toContain("AI training crawls. Source: server log.");
    expect(html).toContain("no training crawler</span>");
    expect(html).toContain("Perplexity, no training crawler");
    expect(html).toContain("Google doesn&#x27;t say which of its fetches are for training");
  });

  it("follows the hero's filter (§2.8): search dims the AI columns; AI classes force the toggle", () => {
    const search = renderMatrix({ selected: "search" });
    expect(search).toContain("Showing search engines only.");
    expect(search.match(/<th scope="col"[^>]*aria-hidden="true"/g)).toHaveLength(5);
    expect(renderMatrix({ selected: "ai_training", chosen: "answer" })).toContain(
      "AI training crawls. Source",
    );
    expect(renderMatrix({ selected: "broken" })).toContain("This map only covers search engines and AI.");
  });

  it("never calls a young record's blank a 30-day gap", () => {
    const html = renderMatrix({ coverage: "2026-09-26T13:00:00Z" });
    expect(html).toContain("The server record starts on Sep 26, so this map covers 3 days so far, not 30.");
    expect(html).toContain("(/journal) since Sep 26.");
  });
});

const hostile = "<img src=x onerror=alert(1)>";
function notFound(extra: Partial<NotFoundResponse> = {}): NotFoundResponse {
  const seen = {
    first_seen: "2026-09-23T10:00:00Z",
    last_seen: "2026-09-28T10:00:00Z",
    redirect_exists: false,
  };
  return {
    period: "7d",
    broken: [
      { path: "/old-shop", count: 4, top_referrer: "/journal/x", referrer_kind: "internal", ...seen },
      { path: "/favicon.ico", count: 3, top_referrer: null, referrer_kind: null, ...seen },
      { path: "/retired", count: 2, top_referrer: null, referrer_kind: null, ...seen, redirect_exists: true },
      { path: `/${hostile}`, count: 1, top_referrer: "//evil.example/x", referrer_kind: "internal", ...seen },
      {
        path: "//evil.example/y",
        count: 1,
        top_referrer: "https://evil.example",
        referrer_kind: "external",
        ...seen,
      },
      { path: "/z", count: 1, top_referrer: "javascript:alert(1)", referrer_kind: "internal", ...seen },
    ],
    broken_total: 7,
    scanners_held_total: 2878,
    scanner_top: [{ rule_id: "env", label: "/.env and variations", count: 1204 }],
    ingest: INGEST,
    ...extra,
  };
}
function renderLedger(selected: TrafficClass | null = null, data = notFound()) {
  return inRouter(
    createElement(NotFoundLedger, {
      result: { ok: true as const, data },
      period: "7d",
      selected,
      pages: [{ path: "/shop", title: "Shop" }],
      onRetry: () => {},
      busy: false,
    }),
  );
}

describe("404 ledger markup (Jony §4)", () => {
  it("offers Add redirect on page-shaped paths only; a file reads 'Needs a file'; a covered row a badge", () => {
    const html = renderLedger();
    expect(html).toContain("Broken links people hit (7)");
    expect(html).toContain("Broken links people hit, last 7 days");
    expect(html).toContain(">Add redirect</button>");
    expect(html).toContain("Needs a file");
    expect(html).toContain("A redirect won&#x27;t fix it; the file needs uploading.");
    // A path the redirect map would refuse gets no button (it would only fail on save).
    const hostileRow = html.slice(html.indexOf("&lt;img src=x"));
    expect(hostileRow.slice(0, hostileRow.indexOf("</tr>"))).not.toContain("Add redirect");
    expect(html).toContain("Redirect added");
  });

  it("holds the probes to one sentence and a disclosure, in no red", () => {
    const html = renderLedger();
    expect(html).toContain("2,878 requests looked for weak spots and found nothing.");
    expect(html).toContain("<summary>Show the top ten</summary>");
    expect(html).toContain("/.env and variations — 1,204");
  });

  it("gives the chosen 404 class the full width (§2.8)", () => {
    expect(renderLedger("broken")).not.toContain("Attack probes, held");
    expect(renderLedger("scanners")).not.toContain("Broken links people hit (");
    expect(renderLedger("people_pages")).toContain("This only covers pages that weren&#x27;t there.");
  });

  it("says so when nothing was broken or probed", () => {
    const html = renderLedger(
      null,
      notFound({ broken: [], broken_total: 0, scanners_held_total: 0, scanner_top: [] }),
    );
    expect(html).toContain("No one hit a broken link in this period.");
    expect(html).toContain("No attack probes in this period.");
  });
});

describe("analytics-hostile-strings, S4 (Orly M-5)", () => {
  it("renders attacker-written paths and referrers as text; links only stay on this origin", () => {
    const html = renderLedger();
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toMatch(/<img|<script|\son\w+="/i);
    const hrefs = [...html.matchAll(/<a [^>]*href="([^"]*)"/g)].map((m) => m[1]);
    expect(hrefs).toEqual(["/journal/x"]);
    expect(html).toContain("https://evil.example");
  });

  it("no HTML sink anywhere in S4's files", () => {
    const here = fileURLToPath(new URL(".", import.meta.url));
    const files = ["crawl", "notfound", "explorer", "redirect"].flatMap((d) =>
      readdirSync(`${here}${d}`).map((f) => `${here}${d}/${f}`),
    );
    files.push(
      fileURLToPath(new URL("../../routes/workbench.audience.requests.tsx", import.meta.url)),
      fileURLToPath(new URL("../../routes/workbench.audience.crawlers.tsx", import.meta.url)),
      fileURLToPath(new URL("../../routes/workbench.audience.not-found.tsx", import.meta.url)),
      fileURLToPath(new URL("../../lib/traffic/crawl.ts", import.meta.url)),
      fileURLToPath(new URL("../../lib/traffic/redirect.ts", import.meta.url)),
    );
    for (const f of files) {
      expect(readFileSync(f, "utf8"), f).not.toMatch(
        /dangerouslySetInnerHTML|innerHTML|insertAdjacentHTML|outerHTML/,
      );
    }
  });
});

describe("request explorer (D-38)", () => {
  it("is a link that opens a closed side panel, and fetches nothing until opened", () => {
    // John, 2026-10-02: a link on the period switch's line, opening a WIDE side panel.
    const html = inRouter(createElement(RequestExplorer, { period: "7d", selected: null }));
    expect(html).toMatch(/<button type="button"[^>]*>Request explorer<\/button>/);
    expect(html).toMatch(/<dialog[^>]*aria-labelledby/);
    expect(html).toContain("Every request");
    expect(html).not.toMatch(/<dialog[^>]* open/);
    expect(html).not.toContain("<table");
  });
});

describe("Add redirect: the route action (redirect-prefill, Orly M-5)", () => {
  afterEach(() => vi.unstubAllGlobals());

  function post(fields: Record<string, string>, headers: Record<string, string> = {}) {
    return {
      request: new Request("http://x/workbench/audience/not-found", {
        method: "POST",
        headers,
        body: new URLSearchParams(fields),
      }),
      context: { apiUrl: "http://backend" },
      params: {},
    } as unknown as Parameters<typeof action>[0];
  }
  function stub(body: unknown, status = 200) {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return Response.json(body, { status });
      }),
    );
    return calls;
  }
  const result = (r: unknown) => (r as { data: unknown }).data;

  it("sends exactly one rule, with the viewer's address for the audit row", async () => {
    const calls = stub({ upserted: 1, skipped: [] });
    const r = await action(
      post({ intent: "add-redirect", from: "/old-shop/", to: "/shop" }, { "x-forwarded-for": "203.0.113.7" }),
    );
    expect(result(r)).toEqual({ ok: true, from: "/old-shop", to: "/shop" });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("http://backend/api/redirects");
    expect(calls[0].init.method).toBe("PUT");
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      rules: [{ old_path: "/old-shop", new_path: "/shop" }],
    });
    expect((calls[0].init.headers as Record<string, string>)["x-forwarded-for"]).toBe("203.0.113.7");
    expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);
  });

  it("hands a skip back as its reason, for the panel to put into words", async () => {
    stub({ upserted: 0, skipped: [{ old_path: "/a", reason: "old_path collides with a live page" }] });
    const r = await action(post({ intent: "add-redirect", from: "/a", to: "/b" }));
    expect(result(r)).toEqual({
      ok: false,
      from: "/a",
      to: "/b",
      skip: "old_path collides with a live page",
    });
  });

  it("refuses an off-site target before any write", async () => {
    const calls = stub({ upserted: 1, skipped: [] });
    for (const to of ["//evil.example/x", "https://evil.example", "/\\evil.example"]) {
      const r = await action(post({ intent: "add-redirect", from: "/old", to }));
      expect((result(r) as { ok: boolean }).ok).toBe(false);
    }
    expect(calls).toHaveLength(0);
  });

  it("nothing is created without the explicit save: loading the tab never writes a redirect", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push(`${init.method ?? "GET"} ${url}`);
        return Response.json(url.endsWith("/ingest") ? INGEST : {});
      }),
    );
    await loader({
      request: new Request("http://x/workbench/audience/not-found?period=7d"),
      context: { apiUrl: "http://backend" },
      params: {},
    } as unknown as Parameters<typeof loader>[0]);
    expect(calls.some((c) => c.includes("/api/redirects"))).toBe(false);
    expect(calls.filter((c) => !c.startsWith("GET "))).toEqual([
      "POST http://backend/api/analytics/traffic/ingest",
    ]);
  });

  it("skips the loader for the AI toggle and after a redirect is added", () => {
    const u = (q: string) => new URL(`http://x/workbench/audience/not-found${q}`);
    const base = { defaultShouldRevalidate: true } as const;
    const args = (a: string, b: string, formData?: FormData) =>
      ({ ...base, currentUrl: u(a), nextUrl: u(b), formData }) as Parameters<typeof shouldRevalidate>[0];
    expect(shouldRevalidate(args("?period=7d", "?period=7d&ai=training"))).toBe(false);
    const fd = new FormData();
    fd.set("intent", "add-redirect");
    expect(shouldRevalidate(args("?period=7d", "?period=7d", fd))).toBe(false);
    expect(shouldRevalidate(args("?period=7d&ai=training", "?period=30d&ai=training"))).toBe(true);
  });
});

describe("each ledger tab ingests on open and reads only its own view (ADR-0105)", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubAll() {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push(`${init.method ?? "GET"} ${url}`);
        return Response.json(url.endsWith("/ingest") ? INGEST : {});
      }),
    );
    return calls;
  }
  const at = (path: string) =>
    ({
      request: new Request(`http://x${path}`),
      context: { apiUrl: "http://backend" },
      params: {},
    }) as never;

  it("Crawlers: ingest, then the 30-day matrix (both views), the record's start and the page list", async () => {
    const calls = stubAll();
    await crawlersLoader(at("/workbench/audience/crawlers?period=today"));
    expect(calls[0]).toBe("POST http://backend/api/analytics/traffic/ingest");
    expect(calls.slice(1).sort()).toEqual(
      [
        "GET http://backend/api/analytics/traffic?period=today",
        "GET http://backend/api/analytics/crawl-matrix?period=30d&view=answer&limit=500&offset=0",
        "GET http://backend/api/analytics/crawl-matrix?period=30d&view=training&limit=500&offset=0",
        "GET http://backend/api/pages",
      ].sort(),
    );
  });

  it("Not found: ingest, then the 404 ledger for the window and the page list", async () => {
    const calls = stubAll();
    await loader(at("/workbench/audience/not-found?period=30d"));
    expect(calls).toEqual([
      "POST http://backend/api/analytics/traffic/ingest",
      "GET http://backend/api/analytics/not-found?period=30d",
      "GET http://backend/api/pages",
    ]);
  });
});
