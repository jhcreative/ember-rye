import type { ReactNode, Ref } from "react";
import { Link, useLocation } from "react-router";

import { parsePeriod, withPeriodParam } from "../../lib/traffic/filter";
import type { Period } from "../../lib/traffic/types";
import s from "./traffic.module.scss";

// The period switch and the row it opens a view with (Traffic, Not found). Its own module, not
// TrafficParts: only the two period views load it, so Crawlers and Statements, which share
// TrafficParts' error line, do not carry it (chunk budgets, chunk-budgets.json).

const PERIODS: ReadonlyArray<[Period, string]> = [
  ["today", "Today"],
  ["7d", "7 days"],
  ["30d", "30 days"],
];

/**
 * D-2: LINKS in a <nav>, wearing the Segmented skin — not the Segmented component. Segmented is
 * a radiogroup that sets a value in place; this control navigates (the URL changes), and a
 * radiogroup would misdescribe that, the same reasoning Tab.tsx gives for links over ARIA tabs.
 */
export function PeriodSwitch({
  current,
  search,
  pathname,
}: {
  current: Period;
  search: string;
  /** The tab the switch belongs to. Each link names its path in full: a search-only link
   *  resolves against whichever route renders it, and the switch should never depend on that. */
  pathname: string;
}) {
  return (
    <nav aria-label="Traffic period" className={s.switch}>
      {PERIODS.map(([value, label]) => (
        <Link
          key={value}
          to={{ pathname, search: withPeriodParam(search, value) }}
          className={s.segment}
          aria-current={value === current ? "page" : undefined}
          preventScrollReset
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}

/**
 * A period-dependent Audience view's opening row (Traffic, Not found): its title, then the
 * period switch right after it — left-aligned, top-aligned, one row, and BOTH pin on scroll.
 * John, 2026-09-30: "put the 7 day filters after title horizontal flex align start and keep that
 * pinned to top on scroll as now with just filter" (ADR-0105 rule 1); then 2026-10-01: "never let
 * wayfinding (titles) and actions (buttons) scroll out of sight" (rule 6), so the title pins too.
 *
 * A fragment on purpose: both are flex ITEMS of the view itself (`.page.withPeriod`), not of a
 * header row, so the switch's sticky range is the whole view rather than one row's height.
 * Keyboard order is title, switch, then the view; the switch keeps its own landmark name.
 */
export function PeriodHead({
  title,
  headingRef,
  hideTitle = false,
  children,
}: {
  title: string;
  headingRef?: Ref<HTMLHeadingElement>;
  /** The Audience tabs (John, 2026-10-02): no visible title, the heading kept for the outline.
   *  Other views (Shop → analytics) keep theirs. */
  hideTitle?: boolean;
  /** What rides the pinned bar after the switch (Traffic: its counts and the explorer link). */
  children?: ReactNode;
}) {
  const { pathname, search } = useLocation();
  return (
    <>
      {/* `hideTitle` — the Audience tabs (John, 2026-10-02: "get rid of title text altogether and
          condense vertically"): their own tab names the view. The heading stays for a screen
          reader's outline and as the focus target on arrival, visually hidden. */}
      <h1
        ref={headingRef}
        tabIndex={headingRef ? -1 : undefined}
        className={hideTitle ? s.vh : s.title}
      >
        {title}
      </h1>
      <div className={s.pinned}>
        <PeriodSwitch
          current={parsePeriod(new URLSearchParams(search))}
          search={search}
          pathname={pathname}
        />
        {children}
      </div>
    </>
  );
}
