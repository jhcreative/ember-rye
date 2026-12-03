import { Outlet, useLocation } from "react-router";

import { SectionTabs } from "../components/SectionTabs";
import { AUDIENCE_TABS, withAudienceState } from "../lib/workbench-nav";

// /workbench/audience — the Audience section (ADR-0105; John, 2026-09-29: "use 'Audience' at top
// level, then make secondary tabs max 5 that include the current site/audience content AND
// organize the current Ledger content into something that doesn't require long scroll/context
// switching … user should see options in header that doesn't scroll away").
//
//   Traffic · Crawlers · Not found · Statements · Settings
//
// The former Traffic tab was one long page — the chart, then who can find each page, then what
// wasn't there, then the request explorer, with Statements as a fourth "period". Each answer is
// a tab now, and the former Site → Audience settings are the fifth. The split is STRUCTURE only:
// each view's internals are as they were, for John and Jony to work inside next.
//
// The row sits in a sticky header (SectionTabs), so it never scrolls away. Where a view depends on
// the window, its period switch sits right after the view's title and pins under the row by
// itself (PeriodHead; John, 2026-09-30, ADR-0105 canon). The tab links carry ?period, ?class and ?ai along, so
// a window or a filter chosen on Traffic still holds on Crawlers and Not found. No data here:
// each tab loads its own, ingest first (lib/traffic/audience.server.ts).
export function meta() {
  return [{ title: "Workbench · Audience" }];
}

export default function AudienceSection() {
  const { search } = useLocation();
  const items = AUDIENCE_TABS.map((t) => ({ ...t, to: withAudienceState(t.to, search) }));
  return (
    <SectionTabs label="Audience sections" items={items}>
      <Outlet />
    </SectionTabs>
  );
}
