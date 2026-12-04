// Every string the Traffic tab derives from data: period line, ingest state, axis, captions,
// the beacon-gap sentence's variant. Exact strings are Jony's §9; each is pinned by a test.
//
// ALL TIMES ARE UTC AND SAY SO (Angela's ruling 1, D-57). Day and month boundaries are UTC on
// the server, so the page formats in UTC, not in the reader's zone: a reader in New York and
// one in London see the same "Sep 22–28". Locale is pinned to en-US for the same reason
// `formatAbsoluteDate` pins it — two laptops must read the same numbers.

import type { IngestStatus, Period, SeriesPoint, TrafficResponse } from "./types";

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

const fmt = (opts: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...opts });
const MONTH_DAY = fmt({ month: "short", day: "numeric" });
const MD = fmt({ month: "numeric", day: "numeric" });
const DAY_NUM = fmt({ day: "numeric" });
const WEEKDAY = fmt({ weekday: "short" });
const MONTH_DAY_YEAR = fmt({ month: "short", day: "numeric", year: "numeric" });
const HH_MM = fmt({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const HH = fmt({ hour: "2-digit", hourCycle: "h23" });

export const num = (n: number) => n.toLocaleString("en-US");
// Composed rather than asked of Intl: en-US renders {weekday, day} as "22 Tue" and adds a comma
// after the weekday, and Jony's strings are "Tue 22" and "Thu Sep 24".
const weekdayDay = (t: number) => `${WEEKDAY.format(t)} ${DAY_NUM.format(t)}`;
const weekdayMonthDay = (t: number) => `${WEEKDAY.format(t)} ${MONTH_DAY.format(t)}`;

const utcYear = (ms: number) => new Date(ms).getUTCFullYear();
const utcMonth = (ms: number) => new Date(ms).getUTCMonth();

/** "Sep 22–28" · "Aug 30 – Sep 28" · with ", 2026" when asked, or when the range spans years. */
function range(a: number, b: number, withYear: boolean): string {
  if (utcYear(a) !== utcYear(b)) return `${MONTH_DAY_YEAR.format(a)} to ${MONTH_DAY_YEAR.format(b)}`;
  const year = withYear ? `, ${utcYear(b)}` : "";
  if (utcMonth(a) === utcMonth(b)) return `${MONTH_DAY.format(a)} to ${DAY_NUM.format(b)}${year}`;
  return `${MONTH_DAY.format(a)} to ${MONTH_DAY.format(b)}${year}`;
}

function periodPoints(resp: TrafficResponse): SeriesPoint[] {
  return resp.classes.find((c) => c.points.length > 0)?.points ?? [];
}

/** The line under the heading: which instants, compared with which, in which zone (§9.1). */
export function formatPeriodLine(resp: TrafficResponse): string {
  const pts = periodPoints(resp);
  const first = Date.parse(pts[0]?.t ?? resp.start);
  if (resp.period === "today") {
    return `Today, ${MONTH_DAY_YEAR.format(first)} · compared with yesterday at this hour · times in UTC`;
  }
  const n = pts.length || Math.round((Date.parse(resp.end) - first) / DAY_MS);
  const last = first + (n - 1) * DAY_MS;
  const shift = n * DAY_MS;
  return `${range(first, last, true)} · compared with ${range(first - shift, last - shift, false)} · times in UTC`;
}

/** Words for "compared with what", in the delta's spoken form (§2.4). */
export function periodWords(period: Period): string {
  if (period === "today") return "the same hours yesterday";
  return period === "7d" ? "the previous 7 days" : "the previous 30 days";
}

export interface IngestLine {
  kind: "current" | "catching_up" | "stale";
  text: string;
}

/**
 * The period line's second half: real ingest state, never a spinner (D-21, PQ-5).
 * `catching_up` says how far behind and how far it has counted; `unavailable` with data is a
 * stale copy and is labelled as one (D-22), because the numbers stopped at `finalized_through`.
 */
export function ingestLine(ingest: IngestStatus, nowIso: string): IngestLine {
  const now = Date.parse(nowIso);
  const through = ingest.finalized_through ? Date.parse(ingest.finalized_through) : null;
  if (ingest.state === "catching_up") {
    if (through === null) return { kind: "catching_up", text: "Catching up on the server records…" };
    // The backend's own count of finished hours not yet counted (C-21), when it sends one.
    const hours = ingest.behind_hours || Math.max(1, Math.ceil((now - through) / HOUR_MS));
    return {
      kind: "catching_up",
      text: `Catching up on ${hours} ${hours === 1 ? "hour" : "hours"} of server records… counted through ${HH_MM.format(through)} UTC`,
    };
  }
  if (ingest.state === "unavailable") {
    return {
      kind: "stale",
      text:
        through === null
          ? "Showing the last good copy."
          : `Showing the last good copy from ${HH_MM.format(through)} UTC.`,
    };
  }
  return { kind: "current", text: `up to date as of ${HH_MM.format(now)} UTC` };
}

/** A bucket's short name: "14" (hour) · "Tue 22" (a week) · "Sep 28" (30 days). */
/** The Traffic table's column header (John, 2026-10-02): `10/1` for a day — the same on 7 and 30
 *  days — and the hour (`00`, `01`, …) on Today, whose columns are the hours of one day. */
export function tableColumnLabel(iso: string, bucket: "hour" | "day"): string {
  const t = Date.parse(iso);
  return bucket === "hour" ? HH.format(t) : MD.format(t);
}

export function bucketLabel(iso: string, bucket: "hour" | "day", n: number): string {
  const t = Date.parse(iso);
  if (bucket === "hour") return HH.format(t);
  return n <= 7 ? weekdayDay(t) : MONTH_DAY.format(t);
}

type B = number | null;

/** `peak 241/day` · `peak 38/hour` · `none this period` · `no record this period`. */
export function peakCaption(values: readonly B[], bucket: "hour" | "day"): string {
  const covered = values.filter((v): v is number => v !== null);
  if (covered.length === 0) return "no record this period";
  const peak = Math.max(...covered);
  return peak === 0 ? "none this period" : `peak ${num(peak)}/${bucket}`;
}

function when(t: number, bucket: "hour" | "day"): string {
  return bucket === "hour" ? `at ${HH_MM.format(t)} UTC` : `on ${weekdayMonthDay(t)}`;
}

/** The row's aria-describedby text (§8.2): where the peak was, and what pressing does. */
export function describeRow(
  points: ReadonlyArray<{ t: string; count: B }>,
  bucket: "hour" | "day",
  pressed: boolean,
): string {
  const action = pressed ? "Press again to clear the filter." : "Press to filter the views below.";
  const covered = points.filter((p) => p.count !== null);
  if (covered.length === 0) return `No record this period. ${action}`;
  const top = covered.reduce((a, b) => ((b.count as number) > (a.count as number) ? b : a));
  if (top.count === 0) return `None this period. ${action}`;
  return `Peak ${num(top.count as number)} ${when(Date.parse(top.t), bucket)}. ${action}`;
}

/**
 * Captions under the axis for buckets with no record (§2.5): where recording began, and every
 * gap after that. Only the drawn buckets count — Today's future hours are not a gap.
 */
export function coverageNotes(
  points: ReadonlyArray<{ t: string; count: B }>,
  bucket: "hour" | "day",
  drawn: number,
): string[] {
  const pts = points.slice(0, drawn);
  const first = pts.findIndex((p) => p.count !== null);
  if (first === -1) return [];
  const notes: string[] = [];
  const at = (i: number) => Date.parse(pts[i].t);
  if (first > 0) {
    notes.push(
      bucket === "hour"
        ? `Recording began at ${HH_MM.format(at(first))} UTC`
        : `Recording began ${MONTH_DAY.format(at(first))}`,
    );
  }
  for (let i = first; i < pts.length; i++) {
    if (pts[i].count !== null) continue;
    let j = i;
    while (j + 1 < pts.length && pts[j + 1].count === null) j++;
    if (bucket === "hour") {
      notes.push(
        `No record for ${MONTH_DAY.format(at(i))}, ${HH_MM.format(at(i))} to ${HH_MM.format(at(j) + HOUR_MS)}`,
      );
    } else {
      notes.push(`No record for ${i === j ? MONTH_DAY.format(at(i)) : range(at(i), at(j), false)}`);
    }
    i = j;
  }
  return notes;
}

export interface BeaconSentence {
  variant: "normal" | "browser_higher" | "none";
  server: string;
  browser: string;
}

/** Which of §9.3's three sentences, and both numbers as printed. Never clamped (§1.5). */
export function beaconSentence(server: number, browser: number): BeaconSentence {
  const variant = browser <= 0 ? "none" : browser > server ? "browser_higher" : "normal";
  return { variant, server: num(server), browser: num(browser) };
}
