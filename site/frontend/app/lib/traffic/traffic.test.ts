// BACKLOG-0265 S3 — the Traffic Ledger's pure view logic (Jen's §S3, red first).
//
// Every failure this feature can have is a number that LOOKS right (the strategy's own
// principle), so each test below pins a count, a string or a coordinate, never "it ran".
// A walk over zero items fails: every iteration asserts how many it walked.

import { describe, expect, it } from "vitest";

import { CLASS_ROWS, GROUPS, seriesByClass } from "./classes";
import { periodDelta } from "./delta";
import { parseClassFilter, parsePeriod, toggleClassFilter, withClassParam } from "./filter";
import {
  beaconSentence,
  coverageNotes,
  describeRow,
  formatPeriodLine,
  ingestLine,
  peakCaption,
} from "./format";
import { drawnCount } from "../trend/geometry";
import { cubicBezier, interpolateYs, resampleOnto } from "../trend/morph";
import type { ClassSeries, TrafficClass, TrafficResponse } from "./types";
import { buildTrafficView } from "./view-model";

const ALL_CLASSES: TrafficClass[] = [
  "ops_checks",
  "scanners",
  "commerce",
  "ai_answer",
  "ai_training",
  "search",
  "seo_tools",
  "other_automation",
  "broken",
  "people_assets",
  "people_pages",
  "unclassified",
];

function days(startIso: string, counts: (number | null)[]) {
  const start = Date.parse(startIso);
  return counts.map((count, i) => ({
    t: new Date(start + i * 86_400_000).toISOString(),
    count,
    provisional: false,
  }));
}

function series(class_id: TrafficClass, counts: number[], previous = 0): ClassSeries {
  return {
    class_id,
    label: class_id,
    total: counts.reduce((a, b) => a + b, 0),
    previous_total: previous,
    change_pct: null,
    points: days("2026-09-22T00:00:00Z", counts),
  };
}

function response(overrides: Partial<TrafficResponse> = {}): TrafficResponse {
  const classes = ALL_CLASSES.map((c, i) => series(c, [i, i + 1, 0, 2, 3, 4, 5]));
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
    uniques: { people_visitor_days: 10, floor: false, gap_days: 0 },
    beacon: { server_people_pages: 1156, beacon_pageviews: 412, note: "" },
    ingest: {
      state: "current",
      reason: null,
      finalized_through: "2026-09-28T19:00:00Z",
      gap_detected: false,
      taxonomy_version: "2026.09.28-1",
      behind_hours: 0,
    },
    coverage_start: "2026-08-01T00:00:00Z",
    previous_coverage_complete: true,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------------------
// seriesByClass — one series per class, in Jony's fixed order, NEVER a summed series.
// ---------------------------------------------------------------------------------------
describe("seriesByClass", () => {
  it("returns one row per class the API sends, in the fixed order, and no summed row", () => {
    const rows = seriesByClass(response().classes);
    expect(rows).toHaveLength(12);
    expect(rows.map((r) => r.key)).toEqual(CLASS_ROWS.map((d) => d.key));
    // Every row is exactly one class's own series, by identity: nothing was added up.
    for (const row of rows) {
      expect(row.series?.class_id).toBe(row.key);
    }
    expect(rows.filter((r) => r.series === null)).toHaveLength(0);
  });

  it("never sorts by volume: a reversed API order gives the same row order", () => {
    const reversed = [...response().classes].reverse();
    expect(seriesByClass(reversed).map((r) => r.key)).toEqual(CLASS_ROWS.map((d) => d.key));
  });

  it("keeps a row the API left out (labels + baseline only), never hides it", () => {
    const rows = seriesByClass(response().classes.filter((c) => c.class_id !== "commerce"));
    expect(rows).toHaveLength(12);
    expect(rows.find((r) => r.key === "commerce")?.series).toBeNull();
  });

  it("appends a class the frontend doesn't know yet instead of dropping it", () => {
    const extra = { ...series("people_pages", [1]), class_id: "new_kind" as TrafficClass, label: "New kind" };
    const rows = seriesByClass([...response().classes, extra]);
    expect(rows).toHaveLength(13);
    expect(rows[12]).toMatchObject({ key: "new_kind", label: "New kind", group: "noise" });
  });

  it("puts Jony's eleven in his order and four groups, then the contract's remainder", () => {
    expect(GROUPS.map((g) => g.label)).toEqual(["People", "Finding you", "Worth a look", "Background noise"]);
    expect(CLASS_ROWS.slice(0, 11).map((d) => d.label)).toEqual([
      "Pages people read",
      "Images & files people loaded",
      "Search engines",
      "AI fetching for an answer",
      "AI reading to learn",
      "Cart & checkout",
      "Broken links people hit",
      "Attack probes, all held",
      "SEO tools",
      "Other automated visitors",
      "Our own checks",
    ]);
    // Two inks only (D-46): signal rows 1–7, noise rows 8+.
    expect(CLASS_ROWS.filter((d) => d.ink === "primary")).toHaveLength(7);
  });

  it('never says "cited" anywhere a label lives (D-55)', () => {
    const everyLabel = [...CLASS_ROWS.map((d) => d.label), ...GROUPS.map((g) => g.label)];
    expect(everyLabel.length).toBeGreaterThan(0);
    expect(everyLabel.join(" ").toLowerCase()).not.toContain("cited");
  });
});

// ---------------------------------------------------------------------------------------
describe("drawnCount (Today stops at the current hour, D-11)", () => {
  const hours = Array.from({ length: 24 }, (_, h) => ({
    t: `2026-09-28T${String(h).padStart(2, "0")}:00:00Z`,
    count: 3,
    provisional: h === 19,
  }));

  it("draws through the current hour and not one bucket after", () => {
    expect(drawnCount(hours, "hour", "2026-09-28T19:02:00Z")).toBe(20);
  });
  it("draws every bucket of a daily period", () => {
    expect(drawnCount(hours.slice(0, 7), "day", "2026-09-28T19:02:00Z")).toBe(7);
  });
});

// ---------------------------------------------------------------------------------------
// periodDelta — D-13 / D-14 and Jen's "a previous value of zero gives new, not ∞".
// ---------------------------------------------------------------------------------------
describe("periodDelta", () => {
  const words = "the previous 7 days";

  it("uses a whole percent, rounded half-up, when the previous period is ≥ 20", () => {
    expect(periodDelta(1156, 1032, { previousCovered: true, words })).toEqual({
      text: "▲ 12%",
      speech: "up 12% from the previous 7 days",
    });
    // 22.5% → 23 (half-up), and down the same way.
    expect(periodDelta(49, 40, { previousCovered: true, words }).text).toBe("▲ 23%");
    expect(periodDelta(31, 40, { previousCovered: true, words }).text).toBe("▼ 23%");
  });

  it("uses the absolute difference below 20, where percentages go wild", () => {
    expect(periodDelta(35, 3, { previousCovered: true, words })).toEqual({
      text: "▲ 32",
      speech: "up 32 from the previous 7 days",
    });
    expect(periodDelta(7, 10, { previousCovered: true, words }).text).toBe("▼ 3");
  });

  it("says no change when equal", () => {
    expect(periodDelta(20, 20, { previousCovered: true, words })).toEqual({
      text: "no change",
      speech: "no change from the previous 7 days",
    });
  });

  it('says "new" from zero, never Infinity or NaN', () => {
    const d = periodDelta(192, 0, { previousCovered: true, words });
    expect(d).toEqual({ text: "new", speech: "none in the previous 7 days" });
    expect(d.text).not.toMatch(/Infinity|NaN/);
  });

  it("shows — when the previous period isn't known to be covered", () => {
    const d = periodDelta(192, 0, { previousCovered: false, words });
    expect(d).toEqual({ text: "—", speech: "not enough history to compare" });
    // Unknown coverage and a zero previous period is the day-one case: it must NOT read "new".
    expect(periodDelta(192, 0, { previousCovered: null, words }).text).toBe("—");
  });

  it("never colors: the text alone carries direction (▲/▼ plus a number or word)", () => {
    for (const [a, b] of [
      [10, 5],
      [5, 10],
      [100, 50],
      [50, 100],
    ]) {
      expect(periodDelta(a, b, { previousCovered: true, words }).text).toMatch(/^[▲▼] /);
    }
  });
});

// ---------------------------------------------------------------------------------------
// Filter + URL state — D-3, D-17.
// ---------------------------------------------------------------------------------------
describe("toggleClassFilter", () => {
  it("selects on the first click and clears on the second", () => {
    const first = toggleClassFilter(null, "ai_answer");
    expect(first).toBe("ai_answer");
    expect(toggleClassFilter(first, "ai_answer")).toBeNull();
  });
  it("moves the single selection to another row", () => {
    expect(toggleClassFilter("ai_answer", "broken")).toBe("broken");
  });
});

describe("URL state", () => {
  it("defaults to 7 days and ignores anything it doesn't know", () => {
    expect(parsePeriod(new URLSearchParams(""))).toBe("7d");
    expect(parsePeriod(new URLSearchParams("period=today"))).toBe("today");
    // Statements are their own Audience tab since ADR-0105, not a window: a stale link reads as 7d.
    expect(parsePeriod(new URLSearchParams("period=statements"))).toBe("7d");
    expect(parsePeriod(new URLSearchParams("period=<script>"))).toBe("7d");
  });
  it("accepts only a known class key, never reflects an unknown one", () => {
    expect(parseClassFilter(new URLSearchParams("class=broken"))).toBe("broken");
    expect(parseClassFilter(new URLSearchParams("class=javascript:alert(1)"))).toBeNull();
  });
  it("sets and removes ?class while keeping ?period", () => {
    expect(withClassParam("?period=30d", "search")).toBe("?period=30d&class=search");
    expect(withClassParam("?period=30d&class=search", null)).toBe("?period=30d");
  });
});

// ---------------------------------------------------------------------------------------
// UTC labels on every period line and axis (ruling 1, D-57).
// ---------------------------------------------------------------------------------------
describe("formatPeriodLine", () => {
  it("names the week, what it is compared with, and UTC", () => {
    expect(formatPeriodLine(response())).toBe("Sep 22 to 28, 2026 · compared with Sep 15 to 21 · times in UTC");
  });

  it("spans months with spaced dashes for 30 days", () => {
    const pts = days("2026-08-30T00:00:00Z", Array(30).fill(1));
    const r = response({
      period: "30d",
      classes: response().classes.map((c) => ({ ...c, points: pts })),
    });
    expect(formatPeriodLine(r)).toBe("Aug 30 to Sep 28, 2026 · compared with Jul 31 to Aug 29 · times in UTC");
  });

  it("reads Today as the date, compared with yesterday at this hour", () => {
    const hours = Array.from({ length: 24 }, (_, h) => ({
      t: `2026-09-28T${String(h).padStart(2, "0")}:00:00Z`,
      count: 1,
      provisional: false,
    }));
    const r = response({
      period: "today",
      bucket: "hour",
      classes: response().classes.map((c) => ({ ...c, points: hours })),
    });
    expect(formatPeriodLine(r)).toBe(
      "Today, Sep 28, 2026 · compared with yesterday at this hour · times in UTC",
    );
  });
});

describe("ingestLine", () => {
  const now = "2026-09-28T19:02:41Z";
  it("says up to date, in UTC, when current", () => {
    expect(ingestLine(response().ingest, now)).toEqual({
      kind: "current",
      text: "up to date as of 19:02 UTC",
    });
  });
  it("says how far behind it is when catching up, never a spinner", () => {
    const ingest = {
      ...response().ingest,
      state: "catching_up" as const,
      finalized_through: "2026-09-28T16:00:00Z",
    };
    expect(ingestLine(ingest, now)).toEqual({
      kind: "catching_up",
      text: "Catching up on 4 hours of server records… counted through 16:00 UTC",
    });
  });
  it("takes the backend's own count of hours behind when it sends one (C-21 behind_hours)", () => {
    // Integration pass: the API counts finished-but-uncounted hours itself; the wall-clock
    // estimate is only the fallback for a response without the figure.
    const ingest = {
      ...response().ingest,
      state: "catching_up" as const,
      finalized_through: "2026-09-28T16:00:00Z",
      behind_hours: 29,
    };
    expect(ingestLine(ingest, now).text).toBe(
      "Catching up on 29 hours of server records… counted through 16:00 UTC",
    );
  });
  it("labels a copy the server can no longer refresh as the last good copy", () => {
    const ingest = { ...response().ingest, state: "unavailable" as const, reason: "log_unreadable" as const };
    expect(ingestLine(ingest, now)).toEqual({
      kind: "stale",
      text: "Showing the last good copy from 19:00 UTC.",
    });
  });
});

describe("peak and coverage captions", () => {
  it("prints the peak per unit, or says none", () => {
    expect(peakCaption([3, 241, 9], "day")).toBe("peak 241/day");
    expect(peakCaption([38], "hour")).toBe("peak 38/hour");
    expect(peakCaption([0, 0], "day")).toBe("none this period");
    expect(peakCaption([null, null], "day")).toBe("no record this period");
  });

  it("captions where recording began and a gap in the middle, in UTC", () => {
    const pts = days("2026-08-30T00:00:00Z", [null, null, 5, 5, null, 5]);
    expect(coverageNotes(pts, "day", pts.length)).toEqual(["Recording began Sep 1", "No record for Sep 3"]);
    const hours = ["00", "01", "02", "03"].map((h, i) => ({
      t: `2026-09-25T${h}:00:00Z`,
      count: (i === 1 || i === 2 ? null : 1) as number,
      provisional: false,
    }));
    expect(coverageNotes(hours, "hour", hours.length)).toEqual(["No record for Sep 25, 01:00 to 03:00"]);
  });

  it("composes the row's description with the peak's bucket and the toggle instruction", () => {
    const pts = days("2026-09-22T00:00:00Z", [3, 9, 241, 4]);
    expect(describeRow(pts, "day", false)).toBe("Peak 241 on Thu Sep 24. Press to filter the views below.");
    expect(describeRow(pts, "day", true)).toBe("Peak 241 on Thu Sep 24. Press again to clear the filter.");
  });
});

describe("beaconSentence (D-5, §9.3)", () => {
  it("picks the normal sentence when the server saw more", () => {
    expect(beaconSentence(1156, 412).variant).toBe("normal");
  });
  it("hands a higher browser figure over as it is, never clamped", () => {
    const s = beaconSentence(300, 412);
    expect(s.variant).toBe("browser_higher");
    expect(s.server).toBe("300");
    expect(s.browser).toBe("412");
  });
  it("says browsers reported nothing rather than printing a zero", () => {
    expect(beaconSentence(1156, 0).variant).toBe("none");
  });
});

// ---------------------------------------------------------------------------------------
// Morph — resample the old series onto the new x positions, tween only y (§7.2).
// ---------------------------------------------------------------------------------------
describe("morph", () => {
  it("evaluates the house easing: ends pinned, and ease-out ahead of linear at the midpoint", () => {
    const ease = cubicBezier(0.2, 0, 0, 1);
    expect(ease(0)).toBe(0);
    expect(ease(1)).toBe(1);
    expect(ease(0.5)).toBeGreaterThan(0.5);
  });

  it("resamples by linear interpolation along the old polyline", () => {
    const old = [
      { x: 0, y: 29 },
      { x: 600, y: 3 },
    ];
    expect(resampleOnto(old, [0, 300, 600])).toEqual([29, 16, 3]);
  });

  it("returns null across an old gap and outside the old drawn range", () => {
    const old = [
      { x: 0, y: 29 },
      { x: 200, y: null },
      { x: 400, y: 3 },
    ];
    expect(resampleOnto(old, [100, 400, 500])).toEqual([null, 3, null]);
  });

  it("tweens only where both states have a point, and lands exactly on the target", () => {
    expect(interpolateYs([29, null, 3], [3, 3, null], 0.5)).toEqual([16, null, null]);
    expect(interpolateYs([29, null, 3], [3, 3, null], 1)).toEqual([3, 3, null]);
  });
});

// ---------------------------------------------------------------------------------------
// The integration pass: the view model reads the API's C-21 facts, not a guess.
// ---------------------------------------------------------------------------------------
describe("buildTrafficView against the C-21 fields", () => {
  const now = "2026-09-29T03:10:00Z";
  const zeroBefore = (covered: boolean) =>
    buildTrafficView(
      response({
        classes: ALL_CLASSES.map((k) => series(k, [0, 0, 0, 0, 0, 0, 5], 0)),
        previous_coverage_complete: covered,
      }),
      now,
    );

  it('a zero previous period that the record COVERED reads "new" (previous_coverage_complete)', () => {
    const rows = zeroBefore(true).rows;
    expect(rows).toHaveLength(12);
    expect(rows.every((r) => r.delta?.text === "new")).toBe(true);
  });

  it('a zero previous period the record did NOT cover reads "—", never "new" (day one)', () => {
    const rows = zeroBefore(false).rows;
    expect(rows).toHaveLength(12);
    expect(rows.every((r) => r.delta?.text === "—")).toBe(true);
  });

  it("carries a null bucket through as no record, never as zero (D-12)", () => {
    const s = series("people_pages", [1, 2, 3, 4, 5, 6, 7]);
    s.points[0] = { ...s.points[0], count: null };
    const view = buildTrafficView(response({ classes: [s] }), now);
    const row = view.rows.find((r) => r.key === "people_pages");
    expect(row?.buckets.map((b) => b.count)).toEqual([null, 2, 3, 4, 5, 6, 7]);
  });
});

describe("tableColumnLabel (John, 2026-10-02)", () => {
  it("is M/D for a day and the hour for Today", async () => {
    const { tableColumnLabel } = await import("./format");
    expect(tableColumnLabel("2026-10-01T00:00:00Z", "day")).toBe("10/1");
    expect(tableColumnLabel("2026-09-03T00:00:00Z", "day")).toBe("9/3");
    expect(tableColumnLabel("2026-10-02T02:00:00Z", "hour")).toBe("02");
  });
});
