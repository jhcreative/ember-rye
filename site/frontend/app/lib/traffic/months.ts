// A statement's address and the list's month strings (BACKLOG-0265 S5, Jony §1.7, §9.1, §9.5).
// Shared by the Statements list (the analytics route) and the statement page (its own route),
// so it stays small: whatever lives here is paid for in both chunks.
//
// ONE SHAPE FOR A MONTH, CHECKED ONCE. `yyyy-mm`, the backend's own `Path(pattern=…)` (contract
// §2.8). The route validates before it fetches, so a hostile segment (`..%2f`, `2026-10%00`)
// never reaches the backend and is never echoed onto the page; and both links on a list row are
// built HERE from the validated month rather than taken from the API's `csv_url` (Orly M-5: a
// string from the wire never becomes an href).
//
// UTC throughout (Angela's ruling 1, D-57): a month is a UTC month, and "closes on December 1"
// is December 1 UTC.

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

const utc = (opts: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...opts });
const MONTH_YEAR = utc({ month: "long", year: "numeric" });
const MONTH_DAY = utc({ month: "long", day: "numeric" });
const MONTH_DAY_YEAR = utc({ month: "long", day: "numeric", year: "numeric" });
const SHORT_DATE = utc({ month: "short", day: "numeric", year: "numeric" });

export function isMonth(s: string): boolean {
  return MONTH_RE.test(s);
}

/** Epoch ms of the month's first instant (UTC). `offset` moves whole months. */
export function monthStart(month: string, offset = 0): number {
  const [y, m] = month.split("-").map(Number);
  return Date.UTC(y, m - 1 + offset, 1);
}

/** "October 2026" */
export const monthName = (month: string) => MONTH_YEAR.format(monthStart(month));

/** "Nov 1, 2026" — the list's Closed on column. */
export const closedOnShort = (iso: string) => SHORT_DATE.format(Date.parse(iso));

export const statementHref = (month: string) => `/workbench/audience/statements/${month}`;

/** A plain download: the session cookie rides it, same origin, no fetch-to-blob (contract §3). */
export const csvHref = (month: string) => `/api/analytics/statements/${month}.csv`;

/** "Next statement: November 2026, closes on December 1." */
export function nextStatementLine(openMonth: string): string {
  return `Next statement: ${monthName(openMonth)}, closes on ${MONTH_DAY.format(monthStart(openMonth, 1))}.`;
}

/** §9.5 — the list before any month has closed. */
export function noStatementsLine(openMonth: string): string {
  return `No closed months yet. Your first statement, for ${monthName(openMonth)}, closes on ${MONTH_DAY_YEAR.format(monthStart(openMonth, 1))}.`;
}
