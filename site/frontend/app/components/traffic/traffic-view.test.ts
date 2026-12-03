// BACKLOG-0265 S3 — the Traffic tab's markup, through renderToStaticMarkup (there is no DOM
// testing library in this tree, by design; Jen's strategy §S3). What a screen reader and a
// keyboard get is decided by this markup, so it is asserted here, not only in the e2e.

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import { internalHref } from "../../lib/traffic/safe-href";
import type { ClassSeries, TrafficClass, TrafficResponse } from "../../lib/traffic/types";
import { buildTrafficView } from "../../lib/traffic/view-model";
import { loader, shouldRevalidate } from "../../routes/workbench.audience.traffic";
import { SmallMultiples, TABLE_ONLY } from "./SmallMultiples";
import { TRAFFIC_TABLE_ONLY } from "../../../e2e/traffic-view";
import { PeriodSwitch } from "./PeriodHead";

const KEYS: TrafficClass[] = [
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

function cls(
  class_id: TrafficClass,
  counts: number[],
  previous: number,
  label: string = class_id,
): ClassSeries {
  return {
    class_id,
    label,
    total: counts.reduce((a, b) => a + b, 0),
    previous_total: previous,
    change_pct: null,
    points: counts.map((count, i) => ({
      t: new Date(Date.parse("2026-09-22T00:00:00Z") + i * 86_400_000).toISOString(),
      count,
      provisional: false,
    })),
  };
}

function resp(classes: ClassSeries[]): TrafficResponse {
  return {
    period: "7d",
    bucket: "day",
    start: "2026-09-22T00:00:00Z",
    end: "2026-09-29T00:00:00Z",
    timezone: "UTC",
    source: "server_log",
    total_requests: classes.reduce((a, c) => a + c.total, 0),
    classes,
    families: null,
    overflow_requests: 0,
    uniques: { people_visitor_days: 1, floor: false, gap_days: 0 },
    beacon: { server_people_pages: 1156, beacon_pageviews: 412, note: "" },
    ingest: {
      state: "current",
      reason: null,
      finalized_through: "2026-09-28T19:00:00Z",
      gap_detected: false,
      taxonomy_version: "t",
      behind_hours: 0,
    },
    coverage_start: "2026-08-01T00:00:00Z",
    previous_coverage_complete: true,
  };
}

const NOW = "2026-09-28T19:02:00Z";
const full = resp(KEYS.map((k, i) => cls(k, [i, 2, 3, 4, 5, 6, 200 + i], 1032)));

// The chart's markup — off for now (TABLE_ONLY, John 2026-10-02) but kept, and kept tested, so
// bringing it back is the one-line change it is meant to be.
function render(selected: string | null, data = full, tableOnly = false) {
  return renderToStaticMarkup(
    createElement(SmallMultiples, {
      view: buildTrafficView(data, NOW),
      bucket: "day",
      range: "Sep 22–28, 2026",
      selected,
      onToggle: () => {},
      drawIn: false,
      tableOnly,
    }),
  );
}

describe("the table is the only view, for now (John, 2026-10-02)", () => {
  it("renders the table, no chart rows and no toggle, by default", () => {
    expect(TABLE_ONLY).toBe(true);
    // The e2e specs mirror the switch (they can't import this component); the two must agree.
    expect(TRAFFIC_TABLE_ONLY).toBe(TABLE_ONLY);
    const html = renderToStaticMarkup(
      createElement(SmallMultiples, {
        view: buildTrafficView(full, NOW),
        bucket: "day",
        range: "Sep 22–28, 2026",
        selected: null,
        onToggle: () => {},
        drawIn: false,
      }),
    );
    expect(html).toContain("<table");
    expect(html).not.toContain("aria-pressed");
    expect(html).not.toMatch(/Show as (chart|table)/);
  });

  it("an empty cell is empty: 'no record' is for a screen reader only, and a 0 is still a 0", () => {
    const sparse = resp(KEYS.map((k, i) => cls(k, i === 0 ? [0, 2, 3, 4, 5, 6, 7] : [], 1032)));
    const html = render(null, sparse, true);
    const visible = html.replace(/<span class="[^"]*vh[^"]*">no record<\/span>/g, "");
    expect(visible).not.toContain("no record");
    expect(html).toContain("no record");
    expect(html).toMatch(/<td>0<\/td>/);
  });
});

describe("small multiples markup", () => {
  it("renders one pressed-state button per class — twelve rows, never one stacked area", () => {
    const html = render(null);
    expect(html.match(/aria-pressed="false"/g)).toHaveLength(12);
    // Twelve row charts, plus the one shared time axis drawn in the same Trend frame (0284).
    expect(html.match(/<svg[^>]*aria-hidden="true"/g)).toHaveLength(13);
    expect(html.match(/<path /g)).toHaveLength(12);
  });

  it("composes each row's accessible name from label, total and spoken delta", () => {
    const html = render(null);
    // 0+2+3+4+5+6+200 = 220 against 1,032 → down 79%.
    expect(html).toContain(
      'aria-label="Pages people read, 220 requests, down 79% from the previous 7 days."',
    );
  });

  it("presses exactly the selected row and shows the filter line with its exit", () => {
    const html = render("ai_answer");
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(html).toMatch(/aria-pressed="true" aria-label="AI fetching for an answer,/);
    expect(html).toContain("Filtered to &quot;AI fetching for an answer&quot;.");
    expect(html).toContain(">Clear filter</button>");
    expect(html).toContain("Press again to clear the filter.");
    expect(render(null)).not.toContain("Filtered to");
  });

  it("puts the table toggle first among the section's focusable elements, with its shortcut", () => {
    const html = render(null);
    const firstButton = html.match(/<button[^>]*>[^<]*/)?.[0] ?? "";
    expect(firstButton).toContain('aria-keyshortcuts="t"');
    expect(firstButton).toContain("Show as table");
  });

  it("says UTC on the time axis and labels the eyebrow with its source", () => {
    const html = render(null);
    expect(html).toContain(">UTC</span>");
    expect(html).toContain("What reached your site · Source: server log");
    for (const g of ["People", "Finding you", "Worth a look", "Background noise"]) {
      expect(html).toContain(`>${g}</h3>`);
    }
  });
});

describe("analytics-hostile-strings (Orly M-5)", () => {
  const hostile = [
    "<img src=x onerror=alert(1)>",
    "//evil.example/x",
    "javascript:alert(1)",
    "/%2F%2Fevil.example",
  ];

  it("renders an API-supplied label as text: no element, no handler, no link", () => {
    const extra = { ...cls("people_pages", [1], 0), class_id: "zz" as TrafficClass, label: hostile[0] };
    const html = render(null, resp([...full.classes, extra]));
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    // React writes every attribute as name="…"; the escaped words inside an aria-label
    // ("… onerror=alert(1) …") are text, which is the point.
    expect(html).not.toMatch(/<img|<script|\son\w+="/i);
    expect(html).not.toContain("<a ");
  });

  it("links a path only when it stays on this origin", () => {
    const origin = "https://rockstarblends.com";
    const verdicts = hostile.map((p) => internalHref(p, origin));
    expect(verdicts).toEqual([null, null, null, "/%2F%2Fevil.example"]);
    for (const href of verdicts) {
      if (href !== null) expect(new URL(href, origin).origin).toBe(origin);
    }
    expect(internalHref("/shop/rockstar-woman", origin)).toBe("/shop/rockstar-woman");
    expect(internalHref("/\\evil.example", origin)).toBeNull();
  });
});

describe("period switch", () => {
  it("is a nav of links with aria-current, keeping the class filter across periods", () => {
    const html = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        null,
        createElement(PeriodSwitch, {
          current: "30d",
          search: "period=30d&class=broken",
          pathname: "/workbench/audience/not-found",
        }),
      ),
    );
    expect(html).toContain('<nav aria-label="Traffic period"');
    // Three windows: Statements are their own Audience tab since ADR-0105.
    expect(html.match(/<a /g)).toHaveLength(3);
    expect(html).not.toContain("Statements");
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    // The switch sits in the Audience layout's header, so each link names the TAB it switches,
    // never the layout's own path (which is Traffic).
    expect(html).toMatch(/href="\/workbench\/audience\/not-found\?period=today&amp;class=broken"/);
    expect(html).toMatch(/aria-current="page"[^>]*>30 days</);
  });
});

describe("route behaviour", () => {
  const u = (s: string) => new URL(`http://x/workbench/audience${s}`);
  const args = (a: string, b: string) =>
    ({ currentUrl: u(a), nextUrl: u(b), defaultShouldRevalidate: true }) as Parameters<
      typeof shouldRevalidate
    >[0];

  it("skips the loader for a class toggle and runs it for anything else", () => {
    expect(shouldRevalidate(args("?period=7d", "?period=7d&class=broken"))).toBe(false);
    expect(shouldRevalidate(args("?period=7d&class=broken", "?period=7d"))).toBe(false);
    expect(shouldRevalidate(args("?period=7d", "?period=30d"))).toBe(true);
    // A revalidate (Try again, Keep counting) is the same URL: it must run.
    expect(shouldRevalidate(args("?period=7d", "?period=7d"))).toBe(true);
  });

  afterEach(() => vi.unstubAllGlobals());

  function stubBackend(trafficStatus = 200) {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push(`${init.method ?? "GET"} ${url}`);
        if (url.endsWith("/ingest")) return Response.json(full.ingest);
        return trafficStatus === 200 ? Response.json(full) : new Response(null, { status: trafficStatus });
      }),
    );
    return calls;
  }
  const loaderArgs = (search: string) =>
    ({
      request: new Request(`http://x/workbench/audience${search}`),
      context: { apiUrl: "http://backend" },
      params: {},
    }) as unknown as Parameters<typeof loader>[0];

  it("POSTs ingest first, then GETs the period — and nothing the other tabs read (ADR-0105)", async () => {
    const calls = stubBackend();
    const data = await loader(loaderArgs("?period=today"));
    expect(calls).toEqual([
      "POST http://backend/api/analytics/traffic/ingest",
      "GET http://backend/api/analytics/traffic?period=today",
    ]);
    expect(data.period).toBe("today");
    expect(data.traffic.ok).toBe(true);
  });

  it("sends a signed-out viewer to sign in, with a way back", async () => {
    stubBackend(401);
    const thrown = await loader(loaderArgs("?period=30d")).catch((e: unknown) => e);
    expect(thrown).toBeInstanceOf(Response);
    expect((thrown as Response).headers.get("location")).toBe(
      "/login?next=%2Fworkbench%2Faudience%3Fperiod%3D30d",
    );
  });
});
