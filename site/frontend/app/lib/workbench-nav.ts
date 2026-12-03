// The Workbench's information architecture in one place (ADR-0105, John 2026-09-29).
//
//   Content · Site · Users · Audience
//     Content  → Pages · Feeds · Galleries · Documents · Tags
//     Site     → Brand · Contact · Fine Print · Export
//     Audience → Traffic · Crawlers · Not found · Statements · Settings
//
// THE MAX-FIVE RULE. "We're establishing max 5 options in any menu pattern as part of our
// cognitive ergonomic philosophy" (John). Every row a Workbench <Tab> renders comes from this
// file (or is named in workbench-nav.test.ts's exemption list with its reason), so the test
// can count them: a sixth option means regrouping, not appending.
//
// Commerce is not a tab any more (retired 2026-09-09, workbench.commerce.tsx): its surfaces are
// the shop pillar's own editor tabs. If it ever returns it is the one conditional tab after
// Audience, which the rule still allows.
//
// Plain data, no React: the Tab primitive renders it, the layouts import it, the test reads it.

import type { TabItem } from "../components/primitives/Tab";

export const MAX_MENU_OPTIONS = 5;

export type WorkbenchRole = "agency" | "admin" | "editor" | "author";

/** A primary tab and the roles that see it. Every primary tab names its roles; there is no default. */
export interface WorkbenchTab extends TabItem {
  roles: readonly WorkbenchRole[];
}

const EVERYONE: readonly WorkbenchRole[] = ["agency", "admin", "editor", "author"];
// Site and Audience read and write editor-tier endpoints (site-settings, alterations, analytics);
// an author is refused every one of them, so an author is never offered the tab (BACKLOG-0295).
// Users too (BACKLOG-0296 R-1, John 2026-09-30): an author's Workbench is Content only. The
// backend still answers an author's own roster row (0288: the blog pipeline reads it); only the
// screen goes.
const EDITOR_UP: readonly WorkbenchRole[] = ["agency", "admin", "editor"];

export const WORKBENCH_TABS: readonly WorkbenchTab[] = [
  { id: "content", label: "Content", to: "/workbench/content", roles: EVERYONE },
  { id: "site", label: "Site", to: "/workbench/site", roles: EDITOR_UP },
  { id: "users", label: "Users", to: "/workbench/users", roles: EDITOR_UP },
  { id: "audience", label: "Audience", to: "/workbench/audience", roles: EDITOR_UP },
];

/**
 * The tabs of `row` that `role` sees. An unknown role (no session answer) sees only what every
 * role sees, so a failed role read never widens the Workbench.
 */
export function tabsFor<T extends WorkbenchTab>(role: WorkbenchRole | null, row: readonly T[]): T[] {
  // Unknown role: only what EVERY role is listed for (compared role by role, not by count, so a
  // row listing four roles of which one is not `author` can't pass — DOD-3 I-1).
  return row.filter((t) =>
    role === null ? EVERYONE.every((r) => t.roles.includes(r)) : t.roles.includes(role),
  );
}

/** The primary tabs `role` sees. An unknown role (no session answer) sees Content only. */
export function workbenchTabsFor(role: WorkbenchRole | null): WorkbenchTab[] {
  return tabsFor(role, WORKBENCH_TABS);
}

/**
 * Where `role` is sent instead of `pathname`, or null when it may stay. The address is judged by
 * the most specific tab that owns it (a subtab over its section), and a tab that doesn't list the
 * role sends it to Content, never to a page that loads and then 403s (BACKLOG-0295 AC-2, 0296).
 * Addresses no tab owns (the page editor, moved addresses) are not this function's to judge.
 */
export function refusedSectionRedirect(pathname: string, role: WorkbenchRole): string | null {
  let owner: WorkbenchTab | undefined;
  for (const t of ALL_ROLE_TABS) {
    if (pathname !== t.to && !pathname.startsWith(`${t.to}/`)) continue;
    if (!owner || t.to.length > owner.to.length) owner = t;
  }
  if (!owner || owner.roles.includes(role)) return null;
  return "/workbench/content";
}

// Pages is the section's index, so /workbench/content IS the page list (no redirect hop on the
// screen opened most often). The Tab primitive's longest-match rule keeps Pages from lighting on
// /workbench/content/feeds.
//
// Pages is an author's whole Workbench (BACKLOG-0296 R-3). The other four are site-wide: Feeds and
// Galleries save through `PUT /api/site-settings`, Tags' writes and the Documents list are
// editor-tier, so an author offered them met a screen that 403'd (Feeds called two editor-only
// endpoints on load). Same rule as 0295, one row down: never offer what will be refused.
export const CONTENT_TABS: readonly WorkbenchTab[] = [
  { id: "pages", label: "Pages", to: "/workbench/content", roles: EVERYONE },
  { id: "feeds", label: "Feeds", to: "/workbench/content/feeds", roles: EDITOR_UP },
  { id: "galleries", label: "Galleries", to: "/workbench/content/galleries", roles: EDITOR_UP },
  { id: "documents", label: "Documents", to: "/workbench/content/documents", roles: EDITOR_UP },
  { id: "tags", label: "Tags", to: "/workbench/content/tags", roles: EDITOR_UP },
];

// Audience moved out to its own top-level tab (its settings are the Audience section's last
// tab). Brand keeps its address; /workbench/site forwards to it.
export const SITE_TABS: readonly WorkbenchTab[] = [
  { id: "brand", label: "Brand", to: "/workbench/site/brand", roles: EDITOR_UP },
  { id: "contact", label: "Contact", to: "/workbench/site/contact", roles: EDITOR_UP },
  { id: "fine-print", label: "Fine Print", to: "/workbench/site/fine-print", roles: EDITOR_UP },
  { id: "export", label: "Export", to: "/workbench/site/export", roles: EDITOR_UP },
];

// The former Traffic tab's one long scroll, split by the question each part answers (Jony to
// confirm): how much and from whom · who can find each page · what wasn't there · the closed
// months · how the site reaches and measures people (the former Site → Audience).
export const AUDIENCE_TABS: readonly WorkbenchTab[] = [
  { id: "traffic", label: "Traffic", to: "/workbench/audience", roles: EDITOR_UP },
  { id: "crawlers", label: "Crawlers", to: "/workbench/audience/crawlers", roles: EDITOR_UP },
  { id: "not-found", label: "Not found", to: "/workbench/audience/not-found", roles: EDITOR_UP },
  { id: "statements", label: "Statements", to: "/workbench/audience/statements", roles: EDITOR_UP },
  { id: "settings", label: "Settings", to: "/workbench/audience/settings", roles: EDITOR_UP },
];

/**
 * Workbench addresses that sit on no tab but still belong to a role (DOD-3 L-1, 2026-10-01): the
 * Alterations ledger (a SidePanel off Site → Brand, also reachable at its own address) and the
 * retired Commerce section's surviving routes. Both read editor-tier endpoints, so an author is
 * sent to Content rather than left on a screen that 403s. Not rendered anywhere; judged only.
 */
const OFF_TAB_ADDRESSES: readonly WorkbenchTab[] = [
  { id: "alterations", label: "Alterations", to: "/workbench/alterations", roles: EDITOR_UP },
  { id: "commerce", label: "Commerce", to: "/workbench/commerce", roles: EDITOR_UP },
];

/** Every address that declares roles: the primary bar, the three section rows, the off-tab ones. */
const ALL_ROLE_TABS: readonly WorkbenchTab[] = [
  ...WORKBENCH_TABS,
  ...CONTENT_TABS,
  ...SITE_TABS,
  ...AUDIENCE_TABS,
  ...OFF_TAB_ADDRESSES,
];

/** The page editor's Images tab's own secondary row (v0.9.83 item 4) — Galleries first. */
export function imageSectionTabs(slug: string): TabItem[] {
  return [
    { id: "galleries", label: "Galleries", to: `/workbench/${slug}/media` },
    { id: "images", label: "Images", to: `/workbench/${slug}/media/images` },
  ];
}

/** Every static row, by the <nav> label it renders under — what the max-five test walks. */
export const WORKBENCH_TAB_ROWS: Readonly<Record<string, readonly TabItem[]>> = {
  "Editor sections": WORKBENCH_TABS,
  "Content sections": CONTENT_TABS,
  "Site sections": SITE_TABS,
  "Audience sections": AUDIENCE_TABS,
  "Image sections": imageSectionTabs("any-page"),
};

/**
 * The Audience state that follows the reader between tabs: the window (`period`), the class a
 * small-multiples row narrowed to (`class`), and the crawl matrix's AI view (`ai`). A filter set
 * on Traffic still narrows Crawlers and Not found, as it narrowed the sections below it on the
 * one long page, and each of those views already says so in its own note.
 */
export function withAudienceState(to: string, search: string): string {
  const from = new URLSearchParams(search);
  const kept = new URLSearchParams();
  for (const key of ["period", "class", "ai"]) {
    const v = from.get(key);
    if (v) kept.set(key, v);
  }
  const q = kept.toString();
  return q ? `${to}?${q}` : to;
}

/**
 * Where an address from before ADR-0105 lives now — bookmarks, links in docs and emails, e2e.
 * Returns the new path + search, or null when the address was never moved. Pure, so the table
 * is unit-tested; `workbench.moved.tsx` is the one route that answers with it.
 */
export function movedWorkbenchPath(pathname: string, search: string): string | null {
  const sp = new URLSearchParams(search);
  const keep = (to: string, drop: string[] = []) => {
    const next = new URLSearchParams(sp);
    for (const d of drop) next.delete(d);
    const q = next.toString();
    return q ? `${to}?${q}` : to;
  };
  const path = pathname.replace(/\/+$/, "");
  switch (path) {
    case "/workbench/site-feeds":
      return keep("/workbench/content/feeds");
    case "/workbench/site-galleries":
      return keep("/workbench/content/galleries");
    case "/workbench/site-documents":
      return keep("/workbench/content/documents");
    case "/workbench/tags":
      return keep("/workbench/content/tags");
    case "/workbench/analytics":
      // The old tab's Statements were a fourth "period"; they are their own tab now.
      return sp.get("period") === "statements"
        ? keep("/workbench/audience/statements", ["period"])
        : keep("/workbench/audience");
    case "/workbench/analytics/requests":
      return keep("/workbench/audience/requests");
  }
  const month = /^\/workbench\/analytics\/statements\/([^/]+)$/.exec(path);
  if (month) return keep(`/workbench/audience/statements/${month[1]}`);
  return null;
}
