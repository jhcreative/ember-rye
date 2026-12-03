import { Outlet } from "react-router";

import { SectionTabs } from "../components/SectionTabs";
import { useWorkbenchRole } from "../lib/use-workbench-role";
import { CONTENT_TABS, tabsFor } from "../lib/workbench-nav";

// /workbench/content — the Content section (ADR-0105; John, 2026-09-29: "rework the current
// pages tab to have secondary tabs that read Pages, Feeds, Galleries, Documents, Tags — each of
// these should feature an edge to edge table with like presentation"). A layout with no data of
// its own: each list keeps its own loader and action, and the row sticks above them.
export function meta() {
  return [{ title: "Workbench · Content" }];
}

// An author's row is Pages only (BACKLOG-0296 R-3); the rest are editor-tier site-wide screens.
export default function ContentSection() {
  const role = useWorkbenchRole();
  return (
    <SectionTabs label="Content sections" items={tabsFor(role, CONTENT_TABS)}>
      <Outlet />
    </SectionTabs>
  );
}
