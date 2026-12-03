import type { MouseEvent } from "react";
import { Link, useLocation } from "./router";
import { Inline } from "./Inline";
import styles from "./Tab.module.scss";

// Tab — a "complex primitive": a horizontal bar of physical-looking tabs that
// drive ROUTER navigation. Composed of Inline (the row) + link controls, with its
// own skin so it reads as stacked physical tabs sitting on a baseline.
//
// HONEST SEMANTICS — this is NAVIGATION, not the ARIA tabs pattern. Each tab is a
// real <Link> to a route; activating it changes the URL and swaps the lazily-
// loaded route module rendered in the <Outlet/> below. The WAI-ARIA `tablist`/
// `tab`/`tabpanel` pattern (with roving arrow-key focus and same-DOM panels) would
// MISDESCRIBE that to assistive tech, so we use the correct construct: a <nav>
// landmark of links with `aria-current="page"` on the active one. It looks like
// tabs; it speaks as navigation (PQ-6, design language v1).
//
// SAVE-ON-NAVIGATE — the bar only emits intent. To persist before leaving a tab
// (the page editor's model: switching tabs saves), pass `onNavigate`, call
// `event.preventDefault()`, run the save, then navigate() yourself when it
// resolves. Without `onNavigate`, tabs are plain instant routed navigation.
//
// The consumer places the lazily-loaded content in an <Outlet/> (or any panel)
// directly below this bar — the primitive owns the BAR only, maximally reusable.

export interface TabItem {
  id: string;
  label: string;
  to: string; // the route this tab navigates to (deep-linkable; may carry a ?query)
}

interface TabProps {
  items: readonly TabItem[];
  // Accessible name for the <nav> landmark (e.g. "Editor sections"). Required —
  // an unnamed nav landmark is a screen-reader smell when more than one exists.
  label: string;
  // Optional interception point for save-on-navigate. Receives the target item
  // and the click event; preventDefault() to take over navigation.
  onNavigate?: (item: TabItem, event: MouseEvent<HTMLAnchorElement>) => void;
}

export function Tab({ items, label, onNavigate }: TabProps) {
  const { pathname } = useLocation();
  // A tab stays lit while you are on a view BENEATH it (John, 2026-08-04). Active was an exact
  // path match, so opening the payment-script evidence — one route under Commerce — left the
  // whole bar unlit and the reader with no idea which section they were in.
  //
  // LONGEST MATCH WINS, and that is what makes a prefix rule safe here. A section's first tab
  // is often the section's own path ("/workbench/content" is Pages), so a plain "starts with"
  // test would light Pages on every Content screen. Scoring each item and keeping the longest hit
  // gives "/workbench/content/feeds" to Feeds and "/workbench/content" to Pages, with no tab
  // needing to know about any other. The "/" boundary check stops "/workbench/sitemap" from
  // matching a "/workbench/site" tab.
  //
  // Only the PATH of `to` is matched: a tab may carry query state along (the Audience tabs keep
  // the reporting window and filter as you move between them, ADR-0105), and that must not
  // unlight the tab you are on.
  const pathOf = (to: string) => to.split("?")[0];
  const activeTo = items
    .filter((i) => pathname === pathOf(i.to) || pathname.startsWith(`${pathOf(i.to)}/`))
    .sort((a, b) => pathOf(b.to).length - pathOf(a.to).length)[0]?.to;
  return (
    <nav aria-label={label} className={styles.bar}>
      <Inline gap="narrow">
        {items.map((item) => {
          const active = item.to === activeTo;
          return (
            <Link
              key={item.id}
              to={item.to}
              className={active ? `${styles.tab} ${styles.active}` : styles.tab}
              aria-current={active ? "page" : undefined}
              onClick={onNavigate ? (e) => onNavigate(item, e) : undefined}
            >
              {item.label}
            </Link>
          );
        })}
      </Inline>
    </nav>
  );
}
