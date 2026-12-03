// ADR-0105 — the Workbench IA: the max-five rule, walked over every tab row the Workbench
// renders, and the table of addresses that moved.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  AUDIENCE_TABS,
  CONTENT_TABS,
  MAX_MENU_OPTIONS,
  SITE_TABS,
  WORKBENCH_TAB_ROWS,
  WORKBENCH_TABS,
  movedWorkbenchPath,
  refusedSectionRedirect,
  tabsFor,
  withAudienceState,
  workbenchTabsFor,
} from "./workbench-nav";

const ROUTES = join(dirname(fileURLToPath(import.meta.url)), "..", "routes");

// A row composed per page at render time, so it can't be counted from data here. Each is named
// with the reason and audited by hand in ADR-0105 — never a silent skip.
const EXEMPT: Record<string, string> = {
  "Page sections":
    "the page editor's bar: core tabs + the module registry's claimed tabs + Reviews, composed per page (ADR-0105 §audit)",
};

/** Every `<Tab …>` / `<SectionTabs …>` in a Workbench route, with the nav label it renders. */
function tabRowsInSource(): { file: string; label: string }[] {
  const found: { file: string; label: string }[] = [];
  for (const file of readdirSync(ROUTES).filter((f) => /^workbench.*\.tsx$/.test(f))) {
    const src = readFileSync(join(ROUTES, file), "utf8");
    for (const m of src.matchAll(/<(?:Tab|SectionTabs)\b/g)) {
      const tag = src.slice(m.index, m.index + 400);
      const label = /\blabel="([^"]+)"/.exec(tag)?.[1];
      found.push({ file, label: label ?? "(no literal label)" });
    }
  }
  return found;
}

describe("max five options in any Workbench menu (ADR-0105, John 2026-09-29)", () => {
  const inSource = tabRowsInSource();

  it("walked every tab row the Workbench renders — and there are some", () => {
    // Primary + Content + Site + Audience + Images + the page editor's own bar.
    expect(inSource.length).toBeGreaterThanOrEqual(6);
    expect(Object.keys(WORKBENCH_TAB_ROWS).length).toBeGreaterThanOrEqual(5);
  });

  it("every rendered row is either counted here or exempt with its reason", () => {
    for (const { file, label } of inSource) {
      expect(
        label in WORKBENCH_TAB_ROWS || label in EXEMPT,
        `${file} renders a "${label}" tab row this test can't count`,
      ).toBe(true);
    }
  });

  it.each(Object.entries(WORKBENCH_TAB_ROWS))("%s offers at most five", (_label, row) => {
    expect(row.length).toBeGreaterThan(0);
    expect(row.length).toBeLessThanOrEqual(MAX_MENU_OPTIONS);
  });

  it("reads Content · Site · Users · Audience, in that order", () => {
    expect(WORKBENCH_TABS.map((t) => t.label)).toEqual(["Content", "Site", "Users", "Audience"]);
    expect(CONTENT_TABS.map((t) => t.label)).toEqual(["Pages", "Feeds", "Galleries", "Documents", "Tags"]);
    expect(SITE_TABS.map((t) => t.label)).toEqual(["Brand", "Contact", "Fine Print", "Export"]);
    expect(AUDIENCE_TABS.map((t) => t.label)).toEqual([
      "Traffic",
      "Crawlers",
      "Not found",
      "Statements",
      "Settings",
    ]);
  });

  it("every tab in a section row lives under its section's own address", () => {
    const under = (rows: readonly { to: string }[], base: string) =>
      rows.every((t) => t.to === base || t.to.startsWith(`${base}/`));
    expect(under(CONTENT_TABS, "/workbench/content")).toBe(true);
    expect(under(SITE_TABS, "/workbench/site")).toBe(true);
    expect(under(AUDIENCE_TABS, "/workbench/audience")).toBe(true);
  });
});

describe("moved addresses (bookmarks, docs, emails)", () => {
  it.each([
    ["/workbench/site-feeds", "", "/workbench/content/feeds"],
    ["/workbench/site-galleries", "", "/workbench/content/galleries"],
    ["/workbench/site-documents", "", "/workbench/content/documents"],
    ["/workbench/tags", "", "/workbench/content/tags"],
    ["/workbench/analytics", "", "/workbench/audience"],
    ["/workbench/analytics", "?period=30d&class=search", "/workbench/audience?period=30d&class=search"],
    ["/workbench/analytics", "?period=statements", "/workbench/audience/statements"],
    ["/workbench/analytics/requests", "?period=today", "/workbench/audience/requests?period=today"],
    ["/workbench/analytics/statements/2026-09", "?print=1", "/workbench/audience/statements/2026-09?print=1"],
    ["/workbench/site-feeds/", "", "/workbench/content/feeds"],
  ])("%s%s → %s", (path, search, to) => {
    expect(movedWorkbenchPath(path, search)).toBe(to);
  });

  it("answers null for an address that never moved", () => {
    expect(movedWorkbenchPath("/workbench/users", "")).toBeNull();
    expect(movedWorkbenchPath("/workbench/about", "")).toBeNull();
  });
});

describe("Audience state follows the reader between tabs", () => {
  it("keeps the window, the class filter and the AI view; drops everything else", () => {
    expect(
      withAudienceState("/workbench/audience/crawlers", "?period=30d&class=ai_answer&ai=training&x=1"),
    ).toBe("/workbench/audience/crawlers?period=30d&class=ai_answer&ai=training");
    expect(withAudienceState("/workbench/audience/settings", "")).toBe("/workbench/audience/settings");
  });
});

describe("each role sees only the sections it can use (BACKLOG-0295, 0296 R-1)", () => {
  it.each([
    ["agency", ["Content", "Site", "Users", "Audience"]],
    ["admin", ["Content", "Site", "Users", "Audience"]],
    ["editor", ["Content", "Site", "Users", "Audience"]],
    ["author", ["Content"]],
  ] as const)("%s sees %j", (role, labels) => {
    expect(workbenchTabsFor(role).map((t) => t.label)).toEqual(labels);
  });

  it("an unknown role (no session answer) sees Content only", () => {
    expect(workbenchTabsFor(null).map((t) => t.label)).toEqual(["Content"]);
  });

  it("every primary tab declares its roles — there is no default", () => {
    for (const t of WORKBENCH_TABS) expect(t.roles.length, t.id).toBeGreaterThan(0);
  });

  it.each([
    "/workbench/site",
    "/workbench/site/brand",
    "/workbench/site/export",
    "/workbench/audience",
    "/workbench/audience/statements/2026-09",
    "/workbench/users",
  ])("an author at %s goes to Content", (path) => {
    expect(refusedSectionRedirect(path, "author")).toBe("/workbench/content");
  });

  it.each(["/workbench/content", "/workbench/about", "/workbench/sitemap", "/workbench/usersguide", "/workbench/contentx"])(
    "an author at %s stays",
    (path) => {
      expect(refusedSectionRedirect(path, "author")).toBeNull();
    },
  );

  it.each([
    "/workbench/content/feeds",
    "/workbench/content/galleries",
    "/workbench/content/documents",
    "/workbench/content/tags",
    "/workbench/content/tags/new",
  ])("an author at %s (a site-wide Content screen, 0296 R-3) goes to Content", (path) => {
    expect(refusedSectionRedirect(path, "author")).toBe("/workbench/content");
  });

  it("an author's Content row is Pages only; every other role keeps all five (0296 R-3)", () => {
    expect(tabsFor("author", CONTENT_TABS).map((t) => t.label)).toEqual(["Pages"]);
    for (const role of ["agency", "admin", "editor"] as const)
      expect(tabsFor(role, CONTENT_TABS).map((t) => t.label)).toEqual([
        "Pages",
        "Feeds",
        "Galleries",
        "Documents",
        "Tags",
      ]);
    expect(tabsFor(null, CONTENT_TABS).map((t) => t.label)).toEqual(["Pages"]);
  });

  it("every tab in every role-bearing row declares its roles", () => {
    for (const t of [...WORKBENCH_TABS, ...CONTENT_TABS, ...SITE_TABS, ...AUDIENCE_TABS])
      expect(t.roles.length, t.to).toBeGreaterThan(0);
  });

  it.each(["/workbench/alterations", "/workbench/commerce", "/workbench/commerce/ecom/orders"])(
    "an author at the off-tab address %s goes to Content (DOD-3 L-1)",
    (path) => {
      expect(refusedSectionRedirect(path, "author")).toBe("/workbench/content");
      expect(refusedSectionRedirect(path, "editor")).toBeNull();
    },
  );

  it("an unknown role sees only what every role is listed for, compared by role (DOD-3 I-1)", () => {
    const row = [
      { id: "a", label: "A", to: "/x/a", roles: ["agency", "admin", "editor", "author"] as const },
      { id: "b", label: "B", to: "/x/b", roles: ["agency", "admin", "editor", "editor"] as const },
    ];
    expect(tabsFor(null, row).map((t) => t.id)).toEqual(["a"]);
  });

  it("an editor stays everywhere", () => {
    expect(refusedSectionRedirect("/workbench/site/brand", "editor")).toBeNull();
    expect(refusedSectionRedirect("/workbench/audience", "editor")).toBeNull();
    expect(refusedSectionRedirect("/workbench/content/feeds", "editor")).toBeNull();
    expect(refusedSectionRedirect("/workbench/users", "editor")).toBeNull();
  });
});
