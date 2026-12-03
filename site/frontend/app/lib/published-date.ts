// BACKLOG-0454 — a post's Published date, set in the Workbench, so a post can be backdated (old
// podcast episodes, re-runs, imports). The API has taken an explicit `published_at` since BLOG-06
// (editor-tier); this is the field that writes it.
//
// The field is DAY precision, and a chosen day is stored at 12:00 UTC (AC-3): every date this
// site shows is formatted in the reader's own zone, and noon UTC is the same calendar day from
// UTC−11 to UTC+11, where midnight UTC would show as the day before for all of the Americas.
//
// Like the byline (byline-patch.ts), the date rides a save ONLY when the editor changed it.
// Setting it is editor-tier on the server and the whole PUT fails if one field is refused, so an
// untouched date is never sent and an author's autosave can never 403 on it.

/** The words the field and the API (422 PUBLISHED_AT_IN_FUTURE) both use (AC-4). */
export const PUBLISHED_IN_FUTURE = "A post can't be dated after today.";

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A real calendar day as `YYYY-MM-DD`, or false (`2025-13-40`, `15/05/2025`). */
function isCalendarDay(value: string): boolean {
  const m = DAY.exec(value);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === value;
}

/** The stored timestamp as the field's day (its UTC date), or "" when there is none. */
export function publishedOnOf(publishedAt: string | null | undefined): string {
  if (!publishedAt) return "";
  // A read with no zone is UTC: that is what the column stores.
  const iso = /[zZ]|[+-]\d{2}:?\d{2}$/.test(publishedAt) ? publishedAt : `${publishedAt}Z`;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10);
}

/** The reader's own calendar day, `YYYY-MM-DD`: what "today" means at the field. */
export function localToday(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

const HOUR = 3_600_000;

/**
 * Would the API refuse this day? Its rule exactly (routers/_pages/update.py
 * `_refuse_future_published_at`): noon UTC of the day is accepted when it is at most 14 h ahead,
 * or when the day is not after today at UTC+11. So an editor's OWN today is refused in its first
 * hours at UTC+12 (00:00–01:00), +13 (00:00–02:00) and +14 (00:00–03:00), where noon UTC still
 * reads as the next day (second cold review #6). Mirrored here so the field says so first.
 */
export function apiRefusesDay(day: string, now: Date): boolean {
  const when = Date.parse(`${day}T12:00:00Z`);
  if (Number.isNaN(when) || when <= now.getTime() + 14 * HOUR) return false;
  return day > new Date(now.getTime() + 11 * HOUR).toISOString().slice(0, 10);
}

/** The field's error: a day after today is refused here, before the API refuses it (AC-4), and
 *  so, given the clock, is a day the API would refuse (its words, so the two agree). */
export function publishedOnError(value: string, today: string, now?: Date): string | undefined {
  if (!value) return undefined;
  return value > today || (now !== undefined && apiRefusesDay(value, now)) ? PUBLISHED_IN_FUTURE : undefined;
}

/**
 * The PUT fragment for the date: `{}` when unchanged, not a real day, or after `today`; else
 * `{ published_at }` at 12:00 UTC of the chosen day, or `null` to clear a DRAFT's date.
 *
 * A published post's date is never cleared (AC-6): the server would fall back to the create
 * date without saying so, and the post would silently move in the index and the feed. A future
 * day stays on the field with its error and is not sent, so the rest of the save still lands.
 */
export function publishedAtPatch(
  current: string,
  initial: string,
  status: "draft" | "published",
  today: string = localToday(),
  now?: Date,
): { published_at?: string | null } {
  if (current === initial) return {};
  if (current === "") return status === "draft" ? { published_at: null } : {};
  if (!isCalendarDay(current) || publishedOnError(current, today, now)) return {};
  return { published_at: `${current}T12:00:00Z` };
}
