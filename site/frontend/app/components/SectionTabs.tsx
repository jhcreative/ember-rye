import { useLayoutEffect, useRef, type ReactNode } from "react";

import { Tab, type TabItem } from "./primitives";
import "./section-tabs.scss";

// SectionTabs — a Workbench section's secondary row in a header that never scrolls away
// (ADR-0105; John, 2026-09-29: "user should see options in header that doesn't scroll away").
//
// Extracted on its third use (Site, then Content and Audience — Fowler's Rule of Three) from
// the Site layout, and it keeps that layout's classes on purpose: `.tlr-site-tabs-bar` is the
// sticky bar already styled in workbench.scss, and `--tlr-site-tabs-bar-h` is what the settings
// grids' pinned column headings sit under. The bar's height is MEASURED, not a px constant,
// because the Tab primitive's height is rem-derived. Reusing them means no new chrome to style
// and three sections that behave identically.
//
// Under the row sits `--tlr-wb-tab-gap`, the one gap every Workbench tab opens with (ADR-0105
// canon, John 2026-09-30: "make the white space above title below tabs consistent on every
// tab"); the views below start flush. A view's own filters are not part of this header: they
// sit after the view's title and pin by themselves (the Audience period switch, PeriodHead.tsx).

interface SectionTabsProps {
  /** Accessible name for the row's <nav> landmark, e.g. "Content sections". */
  label: string;
  items: readonly TabItem[];
  children: ReactNode;
}

export function SectionTabs({ label, items, children }: SectionTabsProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = rootRef.current;
    const bar = barRef.current;
    if (!root || !bar) return;
    const apply = () => root.style.setProperty("--tlr-site-tabs-bar-h", `${bar.offsetHeight}px`);
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(bar);
    return () => ro.disconnect();
  }, []);

  return (
    <div ref={rootRef} className="tlr-site-tabs">
      <div ref={barRef} className="tlr-site-tabs-bar">
        <Tab label={label} items={items} />
      </div>
      {children}
    </div>
  );
}
