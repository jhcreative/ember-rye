// BACKLOG-0265 S5 — the statements list and the statement page, through renderToStaticMarkup
// (no DOM testing library in this tree, by design; Jen's strategy §S3/§S5), plus both loaders
// against a stubbed `fetch`. What a screen reader, a printer and a hostile path get is decided
// by this markup, so it is asserted here, not only in the e2e.

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import { october } from "../../../lib/traffic/statement.fixture";
import type { StatementListResponse } from "../../../lib/traffic/statement-types";
import { loader as statementsLoader } from "../../../routes/workbench.audience.statements";
import {
  loader as statementLoader,
  shouldRevalidate,
} from "../../../routes/workbench.audience.statements.$month";
import { StatementSheet } from "./StatementSheet";
import { StatementsList } from "./StatementsList";

const LIST: StatementListResponse = {
  statements: [
    {
      month: "2026-10",
      closed_at: "2026-11-01T00:14:09Z",
      taxonomy_version: "2026.10.12-2",
      total_requests: 96_331,
      people_pages: 31_204,
      answer_fetches: 4_112,
      broken_404s: 12,
      coverage_complete: true,
      // Never used: the page builds both links from the validated month (Orly M-5).
      csv_url: "//evil.example/x.csv",
    },
    {
      month: "2026-09",
      closed_at: "2026-10-01T00:09:00Z",
      taxonomy_version: "2026.09.28-1",
      total_requests: 90_114,
      people_pages: 28_977,
      answer_fetches: 3_902,
      broken_404s: 19,
      coverage_complete: false,
      csv_url: "/api/analytics/statements/2026-09.csv",
    },
  ],
  open_month: "2026-11",
};

function list(data: StatementListResponse) {
  return renderToStaticMarkup(createElement(MemoryRouter, null, createElement(StatementsList, { data })));
}

function sheet(body = october()) {
  return renderToStaticMarkup(
    createElement(
      MemoryRouter,
      null,
      createElement(StatementSheet, { body, siteName: "Rockstar Blends", animateStamp: false }),
    ),
  );
}

describe("the statements list (§1.7, D-39)", () => {
  const html = list(LIST);

  it("lists each closed month with its headline numbers, newest first", () => {
    expect(html.indexOf("October 2026")).toBeLessThan(html.indexOf("September 2026"));
    expect(html).toContain("31,204");
    expect(html).toContain("Nov 1, 2026");
    for (const h of [
      "Period",
      "Closed on",
      "Pages people read",
      "AI answer fetches",
      "Broken links",
      "Download",
    ]) {
      expect(html).toContain(`>${h}<`);
    }
  });

  it("offers the CSV as a plain download and the PDF as the statement with ?print=1 (§5.1)", () => {
    expect(html).toMatch(/<a[^>]*href="\/api\/analytics\/statements\/2026-10\.csv"[^>]*download/);
    expect(html).toContain('href="/workbench/audience/statements/2026-10?print=1"');
    expect(html).toContain('aria-label="Open October 2026 statement and print or save as PDF"');
    expect(html).not.toContain("evil.example");
  });

  it("marks a partial month and says when the next statement closes", () => {
    expect(html).toContain(">September 2026 · partial month<");
    expect(html).toContain("Next statement: November 2026, closes on December 1.");
    expect(html).toContain("Statements · Source: server log");
  });

  it("is honest when nothing has closed yet (§9.5)", () => {
    const empty = list({ statements: [], open_month: "2026-10" });
    expect(empty).toContain(
      "No closed months yet. Your first statement, for October 2026, closes on November 1, 2026.",
    );
    expect(empty).not.toContain("<table");
  });
});

describe("the statement page (§1.8, §5.2)", () => {
  const html = sheet();

  it("has one h1 title block and six numbered h2 sections, so the print has an outline", () => {
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
    expect(html).toMatch(/<h1[^>]*>.*Traffic statement.*<\/h1>/s);
    expect(html.match(/<h2[\s>]/g)?.length).toBeGreaterThanOrEqual(7); // six sections + Notes
    for (const t of [
      "Totals by kind · Source: server log",
      "Top pages · Source: server log",
      "Top pages fetched for an answer · Source: server log",
      "Who couldn&#x27;t find what · Source: server log",
      "Broken links people hit · Source: server log",
      "Page views, two ways",
    ]) {
      expect(html).toContain(t);
    }
    expect(html).toContain("October 1 to 31, 2026 (UTC)");
    expect(html).toContain("Closed November 1, 2026, 00:14 UTC · Classification 2026.10.12-2");
  });

  it("stamps CLOSED once, hidden from assistive tech because the line above says it (D-44)", () => {
    expect(html).toMatch(
      /<div[^>]*aria-hidden="true"[^>]*><span>CLOSED<\/span><span>NOV 1, 2026<\/span><\/div>/,
    );
  });

  it("is a semantic table grouped by rowgroup, with the reconciliation line under it", () => {
    expect(html.match(/<th scope="rowgroup"/g)).toHaveLength(4);
    expect(html.match(/<th scope="row"/g)?.length).toBeGreaterThanOrEqual(13);
    expect(html).toContain("All requests");
    expect(html).toContain("(adds up to every line in the server log)");
    expect(html).toMatch(/<thead>/);
  });

  it("links the restated cell to its note and the note back (§5.5)", () => {
    expect(html).toMatch(/4,015<sup><a href="#note-1" id="ref-1"/);
    expect(html).toMatch(/<li id="note-1">/);
    expect(html).toContain('href="#ref-1"');
  });

  it("draws the Daily column only when the body carries it", () => {
    expect(html.match(/<svg/g)).toHaveLength(12);
    const none = sheet(october({ daily: null }));
    expect(none).not.toContain("<svg");
    expect(none).not.toContain(">Daily<");
  });

  it("prints the stored methodology, which names the taxonomy version", () => {
    expect(html).toContain("How this is counted");
    expect(html).toContain("Taxonomy version 2026.10.12-2.");
  });

  it("has a Print or save PDF button and a way back to the list", () => {
    expect(html).toContain(">Print or save PDF</button>");
    expect(html).toMatch(/href="\/workbench\/audience\/statements"[^>]*>← All statements</);
  });

  it("carries the print identifier as an escaped @page margin-box string", () => {
    expect(html).toContain("@bottom-left");
    expect(html).toContain("Rockstar\\20 Blends");
  });
});

describe("analytics-hostile-strings on the statement (Orly M-5)", () => {
  const hostile = [
    "<img src=x onerror=alert(1)>",
    "//evil.example/x",
    "javascript:alert(1)",
    '=HYPERLINK("x")',
  ];
  const body = october({
    top_pages: hostile.map((path, i) => ({ path, count: 10 - i })),
    crawl_gaps: hostile.map((path) => ({ path, columns_missing: ["bing"] })),
    broken: hostile.map((path) => ({
      path,
      count: 1,
      top_referrer: "https://evil.example",
      referrer_kind: "external",
      first_seen: "2026-10-02T00:00:00Z",
      last_seen: "2026-10-03T00:00:00Z",
      redirect_exists: false,
    })),
    top_answer_fetched: hostile.map((path) => ({
      path,
      column: "openai",
      family: "openai.user",
      purpose: "on_request",
      count: 1,
    })),
  });
  const html = sheet(body);

  it("renders paths and referrers as text: no element, no handler, no off-site link", () => {
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toMatch(/<img|<script|\son\w+="/i);
    const hrefs = [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
    for (const h of hrefs) expect(h, h).toMatch(/^(#|\/workbench\/)/);
  });
});

describe("loaders", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stub(routes: Record<string, () => Response>) {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push(`${init.method ?? "GET"} ${url}`);
        for (const [suffix, res] of Object.entries(routes)) if (url.endsWith(suffix)) return res();
        return new Response(null, { status: 500 });
      }),
    );
    return calls;
  }
  const ingest = () =>
    Response.json({
      state: "current",
      reason: null,
      finalized_through: null,
      gap_detected: false,
      taxonomy_version: "t",
    });
  const args = (path: string, params: Record<string, string> = {}) =>
    ({
      request: new Request(`http://x${path}`),
      context: { apiUrl: "http://backend" },
      params,
    }) as never;

  it("the Statements tab POSTs ingest (which is what closes a month), then GETs the list — and only that", async () => {
    const calls = stub({ "/ingest": ingest, "/statements": () => Response.json(LIST) });
    const d = await statementsLoader(args("/workbench/audience/statements"));
    expect(calls).toEqual([
      "POST http://backend/api/analytics/traffic/ingest",
      "GET http://backend/api/analytics/statements",
    ]);
    expect(d.statements.ok).toBe(true);
  });

  it("a malformed month is a 404 that never reaches the backend and is never echoed", async () => {
    const calls = stub({});
    const r = (await statementLoader(args("/workbench/audience/statements/..%2f", { month: "..%2f" }))) as {
      data: { month: string | null; failure: { kind: string } | null };
      init: { status: number } | null;
    };
    expect(calls).toEqual([]);
    expect(r.init?.status).toBe(404);
    expect(r.data.month).toBeNull();
    expect(r.data.failure?.kind).toBe("not_a_month");
  });

  it("an open month answers 409 with the backend's reason, and the page keeps that status", async () => {
    const calls = stub({
      "/statements/2026-11": () =>
        Response.json(
          { error: { code: "STATEMENT_NOT_CLOSED", message: "This month is still open." } },
          { status: 409 },
        ),
    });
    const r = (await statementLoader(
      args("/workbench/audience/statements/2026-11", { month: "2026-11" }),
    )) as {
      data: { failure: { kind: string; status: number | null } | null };
      init: { status: number } | null;
    };
    expect(calls).toEqual(["GET http://backend/api/analytics/statements/2026-11"]);
    expect(r.init?.status).toBe(409);
    expect(r.data.failure?.kind).toBe("open");
  });

  it("a closed month returns the body", async () => {
    stub({ "/statements/2026-10": () => Response.json(october()) });
    const r = (await statementLoader(
      args("/workbench/audience/statements/2026-10", { month: "2026-10" }),
    )) as {
      data: { statement: { month: string } | null };
      init: { status: number } | null;
    };
    expect(r.data.statement?.month).toBe("2026-10");
    expect(r.init?.status ?? 200).toBe(200);
  });

  it("sends a signed-out viewer to sign in, with a way back", async () => {
    stub({ "/statements/2026-10": () => new Response(null, { status: 401 }) });
    const thrown = await statementLoader(
      args("/workbench/audience/statements/2026-10?print=1", { month: "2026-10" }),
    ).catch((e: unknown) => e);
    expect((thrown as Response).headers.get("location")).toBe(
      "/login?next=%2Fworkbench%2Faudience%2Fstatements%2F2026-10%3Fprint%3D1",
    );
  });

  it("dropping ?print=1 after printing doesn't refetch the statement", () => {
    const u = (s: string) => new URL(`http://x/workbench/audience/statements/2026-10${s}`);
    const a = (x: string, y: string) =>
      ({ currentUrl: u(x), nextUrl: u(y), defaultShouldRevalidate: true }) as Parameters<
        typeof shouldRevalidate
      >[0];
    expect(shouldRevalidate(a("?print=1", ""))).toBe(false);
    expect(shouldRevalidate(a("", ""))).toBe(true);
  });
});
