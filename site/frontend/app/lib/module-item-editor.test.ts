// Unit coverage for the item-shaped editor's generic core logic (module-item-editor.ts) —
// MOD-ADMIN-02. Pins the calibration resolution (AC-MA2.07 generic predicate + module-
// declared spec) and the tab-set build with its noun relabel (AC-MA2.01/.02/.03). Pure
// functions, node env, no DOM, no new deps — the page-tree.test.ts posture. The registry is
// a hand-built fake (the real one is scaffold-injected + empty in the template baseline).

import { describe, expect, it } from "vitest";

import type { PageListItem } from "./api.server";
import type { ModuleEntry, ModuleRegistry } from "../modules/types";
import { itemCoreTabs, resolveItemEditor } from "./module-item-editor";

let seq = 0;
function makePage(overrides: Partial<PageListItem> = {}): PageListItem {
  seq += 1;
  return {
    id: `00000000-0000-0000-0000-${String(seq).padStart(12, "0")}`,
    slug: `page-${seq}`,
    title: `Page ${seq}`,
    parent_slug: null,
    sort_order: 0,
    is_home: false,
    page_mode: "navigation",
    module_key: null,
    nav_area: "header",
    status: "published",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

// A fake registry in the shape of a shipped module's itemEditor declaration. `Component` is
// required on ModuleEntry but never read by the resolver — a dummy satisfies the type.
const dummy = (() => null) as unknown as ModuleEntry["Component"];
const registry: ModuleRegistry = {
  widgets: {
    Component: dummy,
    adminLabel: "Widgets",
    itemEditor: { noun: "Widget", coreTabs: ["page", "content", "images"] },
  },
  blog: {
    Component: dummy,
    adminLabel: "Posts",
    itemEditor: { noun: "Post", coreTabs: ["page", "content", "images"], dated: true },
  },
  // A self-table module (Providers analogue): a console, but NO itemEditor — its items are
  // not core pages, so an item child of it (there are none) must not calibrate.
  providers: { Component: dummy, adminLabel: "Providers" },
};

function shop() {
  return makePage({ slug: "widgets", title: "Widgets", page_mode: "module", module_key: "widgets" });
}
function blogPillar() {
  return makePage({ slug: "blog", title: "Blog", page_mode: "module", module_key: "blog" });
}

describe("resolveItemEditor (AC-MA2.07)", () => {
  it("calibrates a product (child of a module pillar) from the module's declaration", () => {
    const product = makePage({ slug: "widget", title: "Widget", parent_slug: "widgets" });
    const cal = resolveItemEditor(registry, [shop(), product], product);
    expect(cal).toEqual({
      moduleKey: "widgets",
      noun: "Widget",
      listLabel: "Widgets",
      pillarSlug: "widgets",
      coreTabs: ["page", "content", "images"],
      // BACKLOG-0454 — a module that does not date its items gives them no Published field.
      dated: false,
    });
  });

  it("calibrates a post from the blog declaration (the one-pattern-two-calibrations case)", () => {
    const post = makePage({ slug: "hello", title: "Hello", parent_slug: "blog" });
    const cal = resolveItemEditor(registry, [blogPillar(), post], post);
    expect(cal?.noun).toBe("Post");
    expect(cal?.listLabel).toBe("Posts");
    expect(cal?.coreTabs).toEqual(["page", "content", "images"]);
    expect(cal?.dated).toBe(true); // BACKLOG-0454 — a post carries its Published date
  });

  it("is null for a normal top-level page (the generic editor)", () => {
    const about = makePage({ slug: "about" });
    expect(resolveItemEditor(registry, [about], about)).toBeNull();
  });

  it("is null for the module pillar ITSELF (it is not its own child)", () => {
    const s = shop();
    expect(resolveItemEditor(registry, [s], s)).toBeNull();
  });

  it("is null for a child of a NORMAL pillar (not a module item)", () => {
    const about = makePage({ slug: "about", title: "About" });
    const team = makePage({ slug: "team", title: "Team", parent_slug: "about" });
    expect(resolveItemEditor(registry, [about, team], team)).toBeNull();
  });

  it("is null when the owning module declares no itemEditor (falls back to generic)", () => {
    // A module pillar owned by 'providers' (has a console but no itemEditor).
    const dir = makePage({ slug: "dir", page_mode: "module", module_key: "providers" });
    const listing = makePage({ slug: "one", parent_slug: "dir" });
    expect(resolveItemEditor(registry, [dir, listing], listing)).toBeNull();
  });
});

describe("itemCoreTabs (AC-MA2.01/.02/.03)", () => {
  it("builds the product tab set, relabelling 'page' → the noun, routing each core tab", () => {
    const tabs = itemCoreTabs(
      { moduleKey: "widgets", noun: "Widget", listLabel: "Widgets", pillarSlug: "widgets", coreTabs: ["page", "content", "images"], dated: false },
      "widget",
    );
    expect(tabs.map((t) => t.label)).toEqual(["Widget", "Content", "Images"]);
    expect(tabs.map((t) => t.to)).toEqual([
      "/workbench/widget",
      "/workbench/widget/content",
      "/workbench/widget/media",
    ]);
    // Feeds is absent — dropped for a product (AC-MA2.01).
    expect(tabs.some((t) => t.id === "feeds")).toBe(false);
  });

  it("builds the post tab set (no Feeds, no Commerce) with the 'Post' relabel", () => {
    const tabs = itemCoreTabs(
      { moduleKey: "blog", noun: "Post", listLabel: "Posts", pillarSlug: "blog", coreTabs: ["page", "content", "images"], dated: true },
      "hello",
    );
    expect(tabs.map((t) => t.label)).toEqual(["Post", "Content", "Images"]);
    expect(tabs.map((t) => t.id)).toEqual(["page", "content", "images"]);
  });
});
