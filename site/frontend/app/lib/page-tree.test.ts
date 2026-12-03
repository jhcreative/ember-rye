// Unit coverage for the editor page-tree view-model (page-tree.ts) — closes the
// 2026-06-09 testing-debt gap. flattenForTable + the grouped pages-table logic shipped
// in PR #4 with no coverage. Pure functions, node env, no DOM, no new deps.
//
// Risk covered: grouped-vs-flat ordering, child indentation (depth), the reorder
// payload (groupOrder/index), the home-is-implicit-first rule, the pillar flag, and the
// order-swap totality. These are what the Table renders by default; getting them wrong
// silently corrupts the editor's page list. Data is factory-generated (PQ-7) — no
// hand-built fixtures, each page distinct by a sequence counter.

import { describe, expect, it } from "vitest";

import type { PageListItem } from "./api.server";
import {
  buildPageTree,
  createParentOptions,
  flattenForTable,
  isCollapsedChild,
  isModuleChild,
  modulePillarSlugs,
  moveInOrder,
  parentOptions,
  visibleAdminPages,
} from "./page-tree";

let seq = 0;
function makePage(overrides: Partial<PageListItem> = {}): PageListItem {
  seq += 1;
  return {
    id: `00000000-0000-0000-0000-${String(seq).padStart(12, "0")}`,
    slug: `page-${seq}`,
    title: `Page ${seq}`,
    sort_order: 0,
    is_home: false,
    page_mode: "navigation",
    nav_area: "header",
    status: "published",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

const home = () => makePage({ slug: "home", title: "Home", is_home: true });

describe("buildPageTree", () => {
  it("extracts home, sorts top-level by sort_order, buckets + sorts children", () => {
    const tree = buildPageTree([
      makePage({ slug: "b", sort_order: 1 }),
      makePage({ slug: "a", sort_order: 0 }),
      makePage({ slug: "a-2", parent_slug: "a", sort_order: 1 }),
      makePage({ slug: "a-1", parent_slug: "a", sort_order: 0 }),
      home(),
    ]);
    expect(tree.home?.slug).toBe("home");
    expect(tree.topLevel.map((n) => n.page.slug)).toEqual(["a", "b"]);
    expect(tree.topLevel[0].isPillar).toBe(true);
    expect(tree.topLevel[0].children.map((c) => c.slug)).toEqual(["a-1", "a-2"]);
  });

  it("flags a childless top-level page isPillar=false; home null when absent", () => {
    const tree = buildPageTree([makePage({ slug: "solo" })]);
    expect(tree.home).toBeNull();
    expect(tree.topLevel[0].isPillar).toBe(false);
    expect(tree.topLevel[0].children).toEqual([]);
  });

  it("breaks sort_order ties deterministically by slug", () => {
    const tree = buildPageTree([
      makePage({ slug: "z", sort_order: 0 }),
      makePage({ slug: "y", sort_order: 0 }),
    ]);
    expect(tree.topLevel.map((n) => n.page.slug)).toEqual(["y", "z"]);
  });
});

describe("flattenForTable", () => {
  it("emits grouped order: home, then each pillar followed by its indented children", () => {
    const rows = flattenForTable(
      buildPageTree([
        home(),
        makePage({ slug: "events", sort_order: 0 }),
        makePage({ slug: "recap", parent_slug: "events", sort_order: 0 }),
        makePage({ slug: "about", sort_order: 1 }),
      ]),
    );
    expect(rows.map((r) => r.page.slug)).toEqual(["home", "events", "recap", "about"]);
    expect(rows.map((r) => r.depth)).toEqual([0, 0, 1, 0]);
    expect(rows.map((r) => r.parentSlug)).toEqual([null, null, "events", null]);
  });

  it("marks home isHome + non-reorderable; every top-level non-home is a pillar", () => {
    const rows = flattenForTable(
      buildPageTree([home(), makePage({ slug: "about", sort_order: 0 })]),
    );
    const homeRow = rows.find((r) => r.page.slug === "home")!;
    expect(homeRow.isHome).toBe(true);
    expect(homeRow.reorderable).toBe(false);
    expect(homeRow.isPillar).toBe(false);
    const about = rows.find((r) => r.page.slug === "about")!;
    expect(about.isPillar).toBe(true);
    expect(about.reorderable).toBe(true);
  });

  it("carries the sibling group order + index for the reorder payload", () => {
    const rows = flattenForTable(
      buildPageTree([
        makePage({ slug: "a", sort_order: 0 }),
        makePage({ slug: "b", sort_order: 1 }),
        makePage({ slug: "a-1", parent_slug: "a", sort_order: 0 }),
        makePage({ slug: "a-2", parent_slug: "a", sort_order: 1 }),
      ]),
    );
    const b = rows.find((r) => r.page.slug === "b")!;
    expect(b.groupOrder).toEqual(["a", "b"]);
    expect(b.index).toBe(1);
    const a2 = rows.find((r) => r.page.slug === "a-2")!;
    expect(a2.groupOrder).toEqual(["a-1", "a-2"]);
    expect(a2.index).toBe(1);
  });

  it("returns no home row when the tree has none", () => {
    const rows = flattenForTable(buildPageTree([makePage({ slug: "only" })]));
    expect(rows.every((r) => !r.isHome)).toBe(true);
    expect(rows).toHaveLength(1);
  });
});

describe("moveInOrder", () => {
  const order = ["a", "b", "c"];
  it("swaps up", () => expect(moveInOrder(order, 1, "up")).toEqual(["b", "a", "c"]));
  it("swaps down", () => expect(moveInOrder(order, 1, "down")).toEqual(["a", "c", "b"]));
  it("is a no-op past the start", () => expect(moveInOrder(order, 0, "up")).toEqual(order));
  it("is a no-op past the end", () => expect(moveInOrder(order, 2, "down")).toEqual(order));
  it("does not mutate its input", () => {
    const input = ["a", "b"];
    moveInOrder(input, 0, "down");
    expect(input).toEqual(["a", "b"]);
  });
});

describe("parentOptions", () => {
  it("returns only top-level non-home pages, sorted (the one-level rule)", () => {
    const opts = parentOptions([
      home(),
      makePage({ slug: "b", sort_order: 1 }),
      makePage({ slug: "a", sort_order: 0 }),
      makePage({ slug: "child", parent_slug: "a", sort_order: 0 }),
    ]);
    expect(opts.map((p) => p.slug)).toEqual(["a", "b"]);
  });

  it("includes a module-mode pillar as a valid parent (BLOG-02b — /blog hosts posts)", () => {
    // A module pillar like /blog is where the blog's core workflow lives: authoring
    // child posts under it. Excluding it here made /blog un-pickable in the Placement
    // select, so a post could not be created or kept under /blog through the editor.
    const opts = parentOptions([
      home(),
      makePage({ slug: "blog", title: "Blog", sort_order: 0, page_mode: "module", module_key: "blog" }),
      makePage({ slug: "about", title: "About", sort_order: 1 }),
    ]);
    expect(opts.map((p) => p.slug)).toEqual(["blog", "about"]);
  });
});

// ── Module-admin IA (ADR-0047 §1/§7) — the generic child-of-a-module-pillar predicate.
// These pin AC-MA1.01 (hidden from tree+count), AC-MA1.03 (excluded from +Page), and
// AC-MA1.10 (core keys on page_mode alone — no module name). A module child is still a
// real page (AC-MA1.02) — the predicate is admin-list-only, it deletes nothing.
describe("modulePillarSlugs", () => {
  it("collects only page_mode='module' pillars, keyed on page_mode (no module name)", () => {
    const set = modulePillarSlugs([
      home(),
      makePage({ slug: "widgets", page_mode: "module", module_key: "widgets" }),
      makePage({ slug: "blog", page_mode: "module", module_key: "blog" }),
      makePage({ slug: "about" }),
    ]);
    expect([...set].sort()).toEqual(["blog", "widgets"]);
  });
});

describe("isModuleChild", () => {
  const set = new Set(["widgets"]);
  it("is true only for a page whose parent is a module pillar", () => {
    expect(isModuleChild(makePage({ slug: "widget", parent_slug: "widgets" }), set)).toBe(true);
  });
  it("is false for the module pillar itself (top-level, no parent)", () => {
    expect(isModuleChild(makePage({ slug: "widgets", page_mode: "module" }), set)).toBe(false);
  });
  it("is false for a child of a normal pillar", () => {
    expect(isModuleChild(makePage({ slug: "team", parent_slug: "about" }), set)).toBe(false);
  });
  it("is false for a top-level page", () => {
    expect(isModuleChild(makePage({ slug: "about" }), set)).toBe(false);
  });
});

describe("visibleAdminPages (AC-MA1.01)", () => {
  it("drops module children but keeps the module pillar and normal pages+children", () => {
    const pages = [
      home(),
      makePage({ slug: "widgets", title: "Widgets", page_mode: "module", module_key: "widgets" }),
      makePage({ slug: "widget", title: "Widget", parent_slug: "widgets" }),
      makePage({ slug: "gadget", title: "Gadget", parent_slug: "widgets" }),
      makePage({ slug: "about", title: "About" }),
      makePage({ slug: "team", title: "Team", parent_slug: "about" }),
    ];
    const visible = visibleAdminPages(pages).map((p) => p.slug).sort();
    // the module pillar stays (a real page); its children do not; about + its child do.
    expect(visible).toEqual(["about", "home", "team", "widgets"]);
  });
});

describe("createParentOptions (AC-MA1.03)", () => {
  it("offers normal pillars as parents but never a module pillar", () => {
    const opts = createParentOptions([
      home(),
      makePage({ slug: "widgets", title: "Widgets", sort_order: 0, page_mode: "module", module_key: "widgets" }),
      makePage({ slug: "about", title: "About", sort_order: 1 }),
    ]);
    expect(opts.map((p) => p.slug)).toEqual(["about"]);
  });
});


// ── Collapse (BACKLOG-0032) ──────────────────────────────────────────────────
// The Bloom dry run put 26 rows on first paint, 17 of them children, on a site whose
// agreed map was five pillars. `flattenForTable` had no collapse state and no other mode.

describe("childCount", () => {
  it("counts a pillar's children, and is 0 for everything that cannot collapse", () => {
    const rows = flattenForTable(
      buildPageTree([
        home(),
        makePage({ slug: "team", title: "Team", sort_order: 0 }),
        makePage({ slug: "dana", title: "Dana", parent_slug: "team" }),
        makePage({ slug: "sam", title: "Sam", parent_slug: "team" }),
        makePage({ slug: "about", title: "About", sort_order: 1 }),
        makePage({ slug: "privacy", title: "Privacy", sort_order: 2, nav_area: "footer" }),
      ]),
    );
    const byslug = Object.fromEntries(rows.map((r) => [r.page.slug, r.childCount]));
    expect(byslug).toEqual({
      home: 0,
      team: 2,
      dana: 0, // a child never has children (the one-level rule)
      sam: 0,
      about: 0, // a childless pillar cannot collapse
      privacy: 0, // footer pages are top-level with nothing to hide
    });
  });
});

describe("isCollapsedChild", () => {
  const rows = flattenForTable(
    buildPageTree([
      home(),
      makePage({ slug: "team", title: "Team", sort_order: 0 }),
      makePage({ slug: "dana", title: "Dana", parent_slug: "team" }),
      makePage({ slug: "about", title: "About", sort_order: 1 }),
      makePage({ slug: "privacy", title: "Privacy", sort_order: 2, nav_area: "footer" }),
    ]),
  );
  const visible = (expanded: Set<string>) =>
    rows.filter((r) => !isCollapsedChild(r, expanded)).map((r) => r.page.slug);

  // The default, and the whole point: an empty set means everything is shut, so a site
  // nobody has touched opens collapsed without any state having to be written first.
  it("hides children by default — the empty set is 'all collapsed'", () => {
    expect(visible(new Set())).toEqual(["home", "team", "about", "privacy"]);
  });

  it("shows a pillar's children once it is opened, and only that pillar's", () => {
    expect(visible(new Set(["team"]))).toEqual(["home", "team", "dana", "about", "privacy"]);
    expect(visible(new Set(["about"]))).toEqual(["home", "team", "about", "privacy"]);
  });

  it("never hides home, a pillar, or a footer/private page", () => {
    for (const row of rows.filter((r) => r.depth === 0)) {
      expect(isCollapsedChild(row, new Set())).toBe(false);
    }
  });
});
