// BACKLOG-0265 S5 — the statements' pure logic: month addresses, the list's strings, the
// statement's view model (grouped totals, the restated cell, the change measured against it, the
// reconciliation line, the numbered notes), the Closed stamp's once-per-viewer rule and the print
// identifier's CSS string. Exact strings are Jony's §9.6; each is pinned here.

import { describe, expect, it } from "vitest";

import {
  closedOnShort,
  csvHref,
  isMonth,
  monthName,
  nextStatementLine,
  noStatementsLine,
  statementHref,
} from "./months";
import { ORDER, line, october } from "./statement.fixture";
import {
  buildStatement,
  closedLine,
  cssString,
  periodLine,
  printIdentifier,
  stampLines,
  stampOnce,
} from "./statement-view";

describe("months: a statement's address and the list's strings", () => {
  it("accepts only yyyy-mm, so a hostile segment never reaches the backend or the page", () => {
    expect(isMonth("2026-10")).toBe(true);
    for (const bad of [
      "2026-13",
      "2026-1",
      "..%2f",
      "2026-10%00",
      "2026-00",
      "",
      "2026-10.csv",
      " 2026-10",
    ]) {
      expect(isMonth(bad), bad).toBe(false);
    }
  });

  it("names months in words and builds both links from the validated month, not from the API", () => {
    expect(monthName("2026-10")).toBe("October 2026");
    expect(statementHref("2026-10")).toBe("/workbench/audience/statements/2026-10");
    expect(csvHref("2026-10")).toBe("/api/analytics/statements/2026-10.csv");
    expect(closedOnShort("2026-11-01T00:14:09Z")).toBe("Nov 1, 2026");
  });

  it("says when the next statement closes, and what an empty list is waiting for (§9.1, §9.5)", () => {
    expect(nextStatementLine("2026-11")).toBe("Next statement: November 2026, closes on December 1.");
    expect(nextStatementLine("2026-12")).toBe("Next statement: December 2026, closes on January 1.");
    expect(noStatementsLine("2026-10")).toBe(
      "No closed months yet. Your first statement, for October 2026, closes on November 1, 2026.",
    );
  });
});

describe("the statement's title block", () => {
  it("prints the period in UTC, and a partial first month says when recording began (§5.2)", () => {
    expect(periodLine(october())).toBe("October 1 to 31, 2026 (UTC)");
    const partial = october({
      coverage: {
        first_line: "2026-10-03T09:00:00Z",
        last_line: "2026-11-01T00:00:00Z",
        gap_hours: 57,
        complete: false,
      },
    });
    expect(periodLine(partial)).toBe("October 3 to 31, 2026 (UTC). Recording began October 3.");
  });

  it("repeats the stamp's fact in text, with the minute and the classification (D-44)", () => {
    expect(closedLine(october())).toBe("Closed November 1, 2026, 00:14 UTC · Classification 2026.10.12-2");
    expect(stampLines("2026-11-01T00:14:09Z")).toEqual(["CLOSED", "NOV 1, 2026"]);
  });
});

describe("buildStatement: totals by kind", () => {
  const v = buildStatement(october());

  it("groups all twelve classes in the hero's fixed order, never by volume", () => {
    expect(v.groups.map((g) => g.label)).toEqual([
      "People",
      "Finding you",
      "Worth a look",
      "Background noise",
    ]);
    expect(v.groups.flatMap((g) => g.rows.map((r) => r.key))).toEqual(ORDER);
    expect(v.groups[0].rows[0].label).toBe("Pages people read");
  });

  it("shows the RESTATED last-month figure with its note, and measures the change against it (§5.5)", () => {
    const answer = v.groups[1].rows.find((r) => r.key === "ai_answer")!;
    expect(answer.lastMonth).toBe(4_015); // 3,902 as closed + 113
    expect(answer.note).toBe(1);
    expect(answer.change.text).toBe("▲ 2%"); // 4,112 vs 4,015, not vs 3,902 (5%)
    const people = v.groups[0].rows[0];
    expect(people.note).toBeNull();
    expect(people.change.text).toBe("▲ 8%");
    expect(people.change.speech).toBe("up 8% from September");
  });

  it("writes the adjustment note in Jony's words, both figures named, the old statement unchanged", () => {
    expect(v.notes[0]).toEqual({
      n: 1,
      text:
        'Adjustment. Under classification 2026.10.12-2, September\'s "AI fetching for an answer" reads 4,015, ' +
        "not the 3,902 on September's statement. September's statement is unchanged. " +
        "This month's change is measured against 4,015. " +
        "2026-09 re-read from the server record under taxonomy 2026.10.12-2 (closed under 2026.09.28-1): " +
        "AI fetching for an answer +113.",
    });
  });

  it("ends the adjustment note with the close's own reason (C-28), one source for why", () => {
    expect(v.notes[0].text.endsWith(october().adjustments[0].reason)).toBe(true);
  });

  it('gives each top page its change on the previous month, and never a false "new" (C-28)', () => {
    const pages = buildStatement(
      october({
        top_pages: [
          { path: "/a", count: 120, previous_count: 100 },
          { path: "/b", count: 7, previous_count: 0 },
          { path: "/c", count: 9, previous_count: null },
        ],
      }),
    );
    expect(pages.hasPageChange).toBe(true);
    expect(pages.topPages.map((p) => p.change.text)).toEqual(["▲ 20%", "new", "—"]);
    const old = buildStatement(october({ top_pages: [{ path: "/a", count: 120 }] }));
    expect(old.hasPageChange).toBe(false);
  });

  it("reconciles: All requests is the sum of every line, and says so only when it is", () => {
    expect(v.all.thisMonth).toBe(v.groups.flatMap((g) => g.rows).reduce((a, r) => a + r.thisMonth, 0));
    expect(v.all.unaccounted).toBe(0);
    const off = buildStatement(october({ total_requests: october().total_requests + 5 }));
    expect(off.all.unaccounted).toBe(5);
  });

  it("with no previous month, every change is — and the opening drops its comparison (§9.6)", () => {
    const first = buildStatement(october({ totals: ORDER.map((k) => line(k, null)), adjustments: [] }));
    expect(first.groups[0].rows[0].change.text).toBe("—");
    expect(first.all.lastMonth).toBeNull();
    expect(first.opening).toBe(
      "In October, your server counted 31,204 page views by people. " +
        "Search engines and AI agents fetched your pages 9,410 times.",
    );
  });

  it("opens with the people count, the change on last month, and the finding-you total", () => {
    expect(v.opening).toBe(
      "In October, your server counted 31,204 page views by people, up 8% on September. " +
        "Search engines and AI agents fetched your pages 9,410 times.",
    );
  });

  it("footnotes every comparison when this month is partial", () => {
    const partial = buildStatement(
      october({
        coverage: {
          first_line: "2026-10-03T09:00:00Z",
          last_line: "2026-11-01T00:00:00Z",
          gap_hours: 57,
          complete: false,
        },
      }),
    );
    expect(partial.partialNote).toBe(2);
    expect(partial.notes[1].text).toBe(
      "Partial month. October has no server record for 57 of its 744 hours, so each change on this " +
        "statement compares part of October with all of September.",
    );
    expect(v.partialNote).toBeNull();
  });

  it("never claims a previous record the first statement doesn't have (integration pass)", () => {
    // The first close on a real stack: recording began mid-month and there is no September
    // statement, so every last_month is null and there is no change to footnote.
    const first = buildStatement(
      october({
        totals: ORDER.map((k) => line(k, null)),
        adjustments: [],
        coverage: {
          first_line: "2026-10-20T00:00:00Z",
          last_line: "2026-11-01T00:00:00Z",
          gap_hours: 456,
          complete: false,
        },
      }),
    );
    expect(first.notes.map((n) => n.text)).toEqual([
      "Partial month. October has no server record for 456 of its 744 hours, and there is no September " +
        "statement to compare it with.",
    ]);
  });

  it("draws the Daily column only when the body carries it (D-41)", () => {
    expect(v.hasDaily).toBe(true);
    expect(v.groups[0].rows[0].daily).toHaveLength(31);
    const none = buildStatement(october({ daily: undefined }));
    expect(none.hasDaily).toBe(false);
    expect(none.groups[0].rows[0].daily).toBeNull();
  });
});

describe("buildStatement: the other sections", () => {
  const v = buildStatement(october());

  it("groups answer fetches by page and names the companies, most fetches first", () => {
    expect(v.answerFetched).toEqual([
      { path: "/science/cbd", count: 130, agents: "Perplexity, OpenAI" },
      { path: "/", count: 100, agents: "Anthropic" },
    ]);
  });

  it("writes every crawl gap as a sentence, the whole-row case in its own words (§3.5)", () => {
    expect(v.gaps).toEqual([
      { lead: "Bing, Apple and Amazon didn't fetch", path: "/about", tail: " in October." },
      { lead: "No search engine or AI fetched", path: "/new-page", tail: " in October." },
    ]);
  });

  it("puts both page-view sources in words, and the visitor-days as a floor when capped", () => {
    expect(v.beacon).toBe(
      "In October, your server counted 31,204 page views by people. Browsers that allow counting reported 11,002.",
    );
    expect(v.visitors).toBe(
      "People came on 9,120 visitor-days, about 294 a day. A visitor is counted once per day.",
    );
    const floor = buildStatement(
      october({ uniques: { people_visitor_days: 9_120, floor: true, gap_days: 0 } }),
    );
    expect(floor.visitors).toContain("at least 9,120 visitor-days");
  });

  it("never says cited (D-55)", () => {
    expect(JSON.stringify(v).toLowerCase()).not.toContain("cited");
  });
});

describe("the Closed stamp animates once per viewer, and not at all if storage fails (D-50)", () => {
  function memory() {
    const m = new Map<string, string>();
    return {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      m,
    };
  }

  it("is true on the first open only, keyed by month", () => {
    const s = memory();
    expect(stampOnce(s, "2026-10")).toBe(true);
    expect(s.m.get("tlr-statement-stamped:2026-10")).toBe("1");
    expect(stampOnce(s, "2026-10")).toBe(false);
    expect(stampOnce(s, "2026-11")).toBe(true);
  });

  it("is false when storage is missing or throws", () => {
    expect(stampOnce(null, "2026-10")).toBe(false);
    const throws = {
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    expect(stampOnce(throws, "2026-10")).toBe(false);
  });
});

describe("the print identifier (§5.4 margin box)", () => {
  it("names the site, the kind and the month", () => {
    expect(printIdentifier("Rockstar Blends", "2026-10")).toBe(
      "Rockstar Blends · Traffic statement · October 2026",
    );
  });

  it("is a CSS string that nothing can break out of: every non-alphanumeric is a hex escape", () => {
    const s = cssString('Evil"}</style><script>x</script>\\');
    expect(s.startsWith('"') && s.endsWith('"')).toBe(true);
    expect(s.slice(1, -1)).toMatch(/^[A-Za-z0-9 \\]*$/);
    expect(s).not.toContain("<");
    expect(cssString("A · B")).toBe('"A\\20 \\b7 \\20 B"');
  });
});
