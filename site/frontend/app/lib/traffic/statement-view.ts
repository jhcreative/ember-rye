// The statement page's view model (BACKLOG-0265 S5; Jony §1.8, §5, §9.6). Pure: a stored
// `StatementBody` in, every string and number the page prints out, each pinned by a test.
//
// A CLOSED STATEMENT NEVER CHANGES (C-12, D-43). Nothing here recomputes a month: the page only
// arranges what the close stored. The one derived figure is the RESTATED previous month, and it is
// derived from two stored facts, not re-counted: S2's close stores `last_month` as the previous
// statement closed it, plus `adjustments[]` as (restated − as closed) per class. So the cell shows
// last_month + delta with a linked note, and the change is measured against that restated figure
// (apples to apples), exactly as the note says.
//
// THE METHODOLOGY IS THE STORED TEXT. Jony's §9.6 gives fixed "How this is counted" wording; the
// close (core/traffic/close.py) already stores its own verbatim footnotes, with the taxonomy version
// and any coverage or "not recomputable" line, inside the statement. A statement printed next year
// must say what it said when it closed, so the page prints the stored list and never a frontend
// copy that could drift after close. (Deviation, recorded in the S5 sign-off.)
//
// UTC throughout (D-57), en-US numbers (two laptops read the same figures).

import { CLASS_ROWS, GROUPS, type GroupKey, type Ink } from "./classes";
import { periodDelta, type Delta } from "./delta";
import { monthName, monthStart } from "./months";
import type { StatementBody } from "./statement-types";
import type { CrawlColumn, TrafficClass } from "./types";

const DAY_MS = 86_400_000;
const utc = (opts: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...opts });
const LONG_DATE = utc({ month: "long", day: "numeric", year: "numeric" });
const MONTH_ONLY = utc({ month: "long" });
const DAY_NUM = utc({ day: "numeric" });
const YEAR = utc({ year: "numeric" });
const HH_MM = utc({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const STAMP_DATE = utc({ month: "short", day: "numeric", year: "numeric" });

export const num = (n: number) => n.toLocaleString("en-US");

/** Madi §4.2 family display names, by crawl column. */
const COLUMN_NAMES: Record<CrawlColumn, string> = {
  google: "Google",
  bing: "Bing",
  apple: "Apple",
  openai: "OpenAI",
  anthropic: "Anthropic",
  perplexity: "Perplexity",
  amazon: "Amazon",
  other_ai: "other AI agents",
};
const ALL_COLUMNS = Object.keys(COLUMN_NAMES).length;

/** "A", "A and B", "A, B and C". */
function andList(xs: readonly string[]): string {
  return xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;
}

const monthWord = (month: string) => MONTH_ONLY.format(monthStart(month));

/** "October 1–31, 2026 (UTC)" · partial: "October 3–31, 2026 (UTC). Recording began October 3." */
export function periodLine(b: StatementBody): string {
  const start = Date.parse(b.period_start);
  const last = Date.parse(b.period_end) - DAY_MS;
  const first = b.coverage.first_line ? Date.parse(b.coverage.first_line) : null;
  const from = first !== null && first >= start + DAY_MS ? first : start;
  const line = `${monthWord(b.month)} ${DAY_NUM.format(from)} to ${DAY_NUM.format(last)}, ${YEAR.format(start)} (UTC)`;
  if (first === null) return `${line}. No server record this month.`;
  return from === start
    ? line
    : `${line}. Recording began ${MONTH_ONLY.format(from)} ${DAY_NUM.format(from)}.`;
}

/** The stamp's fact in words (D-44): "Closed November 1, 2026, 00:14 UTC · Classification …". */
export function closedLine(b: StatementBody): string {
  const t = Date.parse(b.closed_at);
  return `Closed ${LONG_DATE.format(t)}, ${HH_MM.format(t)} UTC · Classification ${b.taxonomy_version}`;
}

export function stampLines(closedAt: string): [string, string] {
  return ["CLOSED", STAMP_DATE.format(Date.parse(closedAt)).toUpperCase()];
}

export interface TotalRow {
  key: string;
  label: string;
  ink: Ink;
  thisMonth: number;
  /** Restated when an adjustment applies; null when there is no previous month to compare. */
  lastMonth: number | null;
  /** The note number on the last-month cell, or null. */
  note: number | null;
  change: Delta;
  daily: Array<number | null> | null;
}
export interface TotalGroup {
  key: GroupKey;
  label: string;
  rows: TotalRow[];
}
export interface Note {
  n: number;
  text: string;
}
export interface GapSentence {
  lead: string;
  path: string;
  tail: string;
}
export interface StatementView {
  groups: TotalGroup[];
  all: { thisMonth: number; lastMonth: number | null; change: Delta; unaccounted: number };
  hasDaily: boolean;
  thisWord: string;
  lastWord: string;
  opening: string;
  notes: Note[];
  /** The note number carried by the Change column header when this month is partial. */
  partialNote: number | null;
  /** `change` against the page's previous-month count (C-28); "—" when that month wasn't recorded. */
  topPages: Array<{ path: string; count: number; change: Delta }>;
  /** False on a statement closed before `previous_count` existed: no Change column, no guess. */
  hasPageChange: boolean;
  answerFetched: Array<{ path: string; count: number; agents: string }>;
  gaps: GapSentence[];
  broken: StatementBody["broken"];
  beacon: string;
  visitors: string;
}

/** "up 8% on September" · "the same as in September" · null when there's nothing to compare. */
function onPrevious(total: number, previous: number | null, prevWord: string): string | null {
  if (previous === null || previous === 0) return null;
  if (total === previous) return `the same as in ${prevWord}`;
  const pct = Math.floor((Math.abs(total - previous) * 100) / previous + 0.5);
  const dir = total > previous ? "up" : "down";
  return pct === 0 ? `${dir} less than 1% on ${prevWord}` : `${dir} ${pct}% on ${prevWord}`;
}

export function buildStatement(b: StatementBody): StatementView {
  const thisWord = monthWord(b.month);
  const prevMonth = new Date(monthStart(b.month, -1)).toISOString().slice(0, 7);
  const lastWord = monthWord(prevMonth);
  const notes: Note[] = [];
  const byKey = new Map(b.totals.map((t) => [t.class_id as string, t]));
  const dailyByKey = b.daily?.length ? new Map(b.daily.map((d) => [d.class_id as string, d.counts])) : null;

  // Forward adjustments to the previous month, one note each, in the order the close wrote them.
  const restatedNote = new Map<string, { note: number; restated: number | null }>();
  for (const a of b.adjustments) {
    if (a.month !== prevMonth || restatedNote.has(a.class_id)) continue;
    const asClosed = byKey.get(a.class_id)?.last_month ?? null;
    const label = CLASS_ROWS.find((r) => r.key === a.class_id)?.label ?? a.class_id;
    const n = notes.length + 1;
    const restated = asClosed === null ? null : asClosed + a.delta;
    notes.push({
      n,
      text:
        restated === null || asClosed === null
          ? `Adjustment. Under classification ${a.taxonomy_to}, ${lastWord}'s "${label}" changes by ${num(a.delta)}. ${lastWord}'s statement is unchanged.`
          : `Adjustment. Under classification ${a.taxonomy_to}, ${lastWord}'s "${label}" reads ${num(restated)}, ` +
            `not the ${num(asClosed)} on ${lastWord}'s statement. ${lastWord}'s statement is unchanged. ` +
            `This month's change is measured against ${num(restated)}.`,
    });
    // The close's own reason (C-28) ends the note, so it says what the close said.
    if (a.reason) notes[notes.length - 1].text += ` ${a.reason}`;
    restatedNote.set(a.class_id, { note: n, restated });
  }

  const hours = Math.round((Date.parse(b.period_end) - Date.parse(b.period_start)) / 3_600_000);
  let partialNote: number | null = null;
  if (!b.coverage.complete) {
    partialNote = notes.length + 1;
    // Integration pass: with no previous statement (every last_month null) there is no change to
    // qualify, and "compares part of August with all of July" would claim a July record that
    // doesn't exist.
    const noPrevious = b.totals.every((t) => t.last_month === null);
    notes.push({
      n: partialNote,
      text:
        `Partial month. ${thisWord} has no server record for ${num(b.coverage.gap_hours)} of its ${num(hours)} hours, ` +
        (noPrevious
          ? `and there is no ${lastWord} statement to compare it with.`
          : `so each change on this statement compares part of ${thisWord} with all of ${lastWord}.`),
    });
  }

  const words = lastWord;
  const change = (t: number, l: number | null) =>
    periodDelta(t, l ?? 0, { previousCovered: l !== null, words });

  const rowOf = (key: string, label: string, ink: Ink): TotalRow => {
    const t = byKey.get(key);
    const adj = restatedNote.get(key);
    const asClosed = t?.last_month ?? null;
    const lastMonth = adj && adj.restated !== null ? adj.restated : asClosed;
    const thisMonth = t?.this_month ?? 0;
    return {
      key,
      label,
      ink,
      thisMonth,
      lastMonth,
      note: adj?.note ?? null,
      change: change(thisMonth, lastMonth),
      daily: dailyByKey ? (dailyByKey.get(key) ?? []) : null,
    };
  };
  const groups: TotalGroup[] = GROUPS.map((g) => ({
    key: g.key,
    label: g.label,
    rows: CLASS_ROWS.filter((r) => r.group === g.key).map((r) => rowOf(r.key, r.label, r.ink)),
  }));
  // A class the frontend doesn't know yet is shown, never dropped: the lines must add up.
  for (const t of b.totals) {
    if (!CLASS_ROWS.some((r) => r.key === t.class_id))
      groups[3].rows.push(rowOf(t.class_id, t.label, "subtle"));
  }

  const rows = groups.flatMap((g) => g.rows);
  const sumThis = rows.reduce((a, r) => a + r.thisMonth, 0);
  const allLast = rows.every((r) => r.lastMonth !== null)
    ? rows.reduce((a, r) => a + (r.lastMonth as number), 0)
    : null;

  const people = rows.find((r) => r.key === "people_pages") ?? rows[0];
  const finding = rows
    .filter((r) => r.key === "search" || r.key === "ai_answer" || r.key === "ai_training")
    .reduce((a, r) => a + r.thisMonth, 0);
  const cmp = onPrevious(people.thisMonth, people.lastMonth, lastWord);
  const opening =
    `In ${thisWord}, your server counted ${num(people.thisMonth)} page views by people${cmp ? `, ${cmp}` : ""}. ` +
    `Search engines and AI agents fetched your pages ${num(finding)} times.`;

  const perPath = new Map<string, { count: number; byCol: Map<CrawlColumn, number> }>();
  for (const f of b.top_answer_fetched) {
    const e = perPath.get(f.path) ?? { count: 0, byCol: new Map() };
    e.count += f.count;
    e.byCol.set(f.column, (e.byCol.get(f.column) ?? 0) + f.count);
    perPath.set(f.path, e);
  }
  const answerFetched = [...perPath.entries()]
    .sort((x, y) => y[1].count - x[1].count)
    .slice(0, 10)
    .map(([path, e]) => ({
      path,
      count: e.count,
      agents: [...e.byCol.entries()]
        .sort((x, y) => y[1] - x[1])
        .map(([c]) => COLUMN_NAMES[c] ?? c)
        .join(", "),
    }));

  const gaps = b.crawl_gaps.map((g) => {
    const who = andList(g.columns_missing.map((c) => COLUMN_NAMES[c] ?? c));
    const lead =
      g.columns_missing.length >= ALL_COLUMNS ? "No search engine or AI fetched" : `${who} didn't fetch`;
    // "other AI agents" can open the list; a sentence still starts with a capital.
    return { lead: lead.charAt(0).toUpperCase() + lead.slice(1), path: g.path, tail: ` in ${thisWord}.` };
  });

  const server = people.thisMonth;
  const browser = b.beacon_pageviews;
  const said = `In ${thisWord}, your server counted ${num(server)} page views by people.`;
  const beacon =
    browser <= 0
      ? `${said} Browsers didn't report any visits this month.`
      : browser > server
        ? `${said} Browsers that allow counting reported ${num(browser)}, more than the server saw. That usually means some real visitors were sorted as automated.`
        : `${said} Browsers that allow counting reported ${num(browser)}.`;
  const days = `${b.uniques.floor ? "at least " : ""}${num(b.uniques.people_visitor_days)} visitor-days`;
  const visitors = `People came on ${days}, about ${num(Math.round(b.people_visitors_daily_avg))} a day. A visitor is counted once per day.`;

  return {
    groups,
    all: {
      thisMonth: b.total_requests,
      lastMonth: allLast,
      change: change(b.total_requests, allLast),
      unaccounted: b.total_requests - sumThis,
    },
    hasDaily: dailyByKey !== null,
    thisWord,
    lastWord,
    opening,
    notes,
    partialNote,
    topPages: b.top_pages.slice(0, 10).map((p) => ({
      path: p.path,
      count: p.count,
      change: change(p.count, p.previous_count ?? null),
    })),
    hasPageChange: b.top_pages.some((p) => p.previous_count !== undefined),
    answerFetched,
    gaps,
    broken: b.broken,
    beacon,
    visitors,
  };
}

// ---- The Closed stamp: once per viewer per statement (D-50) ------------------------------------

type StampStore = Pick<Storage, "getItem" | "setItem">;

/**
 * True exactly once per month per browser. Every read and write is guarded: if storage is absent
 * or throws (a private window, blocked site data), the answer is false and the stamp is simply
 * there, static — never an animation that would replay on every open.
 */
export function stampOnce(store: StampStore | null, month: string): boolean {
  const key = `tlr-statement-stamped:${month}`;
  try {
    if (!store || store.getItem(key) !== null) return false;
    store.setItem(key, "1");
    return store.getItem(key) === "1";
  } catch {
    return false;
  }
}

// ---- Print identifier (§5.4: the @page bottom-left margin box) --------------------------------

export function printIdentifier(siteName: string, month: string): string {
  return `${siteName} · Traffic statement · ${monthName(month)}`;
}

/**
 * A CSS string literal that nothing can escape from. Chromium can't read DOM text into a page
 * margin box (`string-set` is unsupported), so the identifier is written into a `<style>` rule.
 * The site name is editor-written, and a `"`, `}` or `</style>` in it must stay text: every
 * character that isn't an ASCII letter or digit becomes a CSS hex escape (`\20 ` for a space), so
 * the output alphabet is [A-Za-z0-9 \\] plus the two quotes — no markup, no rule break possible.
 */
export function cssString(s: string): string {
  let out = "";
  for (const ch of s) {
    out += /[A-Za-z0-9]/.test(ch) ? ch : `\\${(ch.codePointAt(0) as number).toString(16)} `;
  }
  return `"${out}"`;
}
