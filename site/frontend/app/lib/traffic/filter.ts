// URL state for the Traffic tab (D-3): `?period=` and `?class=`. The URL is the state, so both
// survive reload and the back button. Anything the page doesn't recognise falls back to the
// default and is never reflected back into the page.

import { isKnownClass } from "./classes";
import type { Period, TrafficClass } from "./types";

// The reporting windows. Statements were a fourth "period" on the one-page tab; they are
// Audience's own tab since ADR-0105, so a stale `?period=statements` reads as the default.
const PERIODS: readonly Period[] = ["today", "7d", "30d"];

export function parsePeriod(sp: URLSearchParams): Period {
  const p = sp.get("period");
  return (PERIODS as readonly string[]).includes(p ?? "") ? (p as Period) : "7d";
}

export function parseClassFilter(sp: URLSearchParams): TrafficClass | null {
  const c = sp.get("class");
  return c && isKnownClass(c) ? c : null;
}

/** Single select (D-17): the first click selects, clicking the pressed row clears it, clicking
 *  another row moves the selection. */
export function toggleClassFilter<T extends string>(current: T | null, clicked: T): T | null {
  return current === clicked ? null : clicked;
}

/** The same query string with `class` set or removed; every other parameter is kept. */
export function withClassParam(search: string, key: string | null): string {
  const sp = new URLSearchParams(search);
  if (key) sp.set("class", key);
  else sp.delete("class");
  const s = sp.toString();
  return s ? `?${s}` : "";
}

/** The same query string with `period` set; the class filter rides along (D-3). */
export function withPeriodParam(search: string, period: Period): string {
  const sp = new URLSearchParams(search);
  sp.set("period", period);
  return `?${sp.toString()}`;
}
