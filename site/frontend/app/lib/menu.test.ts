import { describe, expect, it } from "vitest";

import {
  buildMenu,
  buildMenuTree,
  childNavSuppressed,
  type MenuPage,
} from "./menu";

// Test fixtures — the minimal MenuPage shape the header narrows to. page_mode is
// optional in the payload; an absent value must behave as 'navigation' (the
// pre-BLOG-03 default) so ordinary pillars keep their ADR-0032 dropdown.
function page(p: Partial<MenuPage> & Pick<MenuPage, "slug">): MenuPage {
  return {
    title: p.slug,
    sort_order: 0,
    is_home: false,
    parent_slug: null,
    ...p,
  };
}

describe("childNavSuppressed (BLOG-03)", () => {
  it("suppresses children of a module-mode pillar", () => {
    expect(childNavSuppressed(page({ slug: "blog", page_mode: "module" }))).toBe(true);
  });

  it("does NOT suppress a normal navigation pillar", () => {
    expect(childNavSuppressed(page({ slug: "services", page_mode: "navigation" }))).toBe(false);
  });

  it("treats an absent page_mode as navigation (pre-BLOG-03 payload)", () => {
    expect(childNavSuppressed(page({ slug: "services" }))).toBe(false);
  });
});

describe("buildMenuTree child-nav suppression (BLOG-03)", () => {
  it("drops a module pillar's children from the dropdown but keeps the pillar", () => {
    // A /blog module pillar with two published posts as core child pages.
    const pages: MenuPage[] = [
      page({ slug: "home", is_home: true }),
      page({ slug: "blog", title: "Blog", page_mode: "module", sort_order: 1 }),
      page({ slug: "first-post", title: "First Post", parent_slug: "blog" }),
      page({ slug: "second-post", title: "Second Post", parent_slug: "blog" }),
    ];
    const tree = buildMenuTree(pages);

    const blog = tree.find((n) => n.slug === "blog");
    expect(blog).toBeDefined();
    // Pillar present in the header...
    expect(blog?.title).toBe("Blog");
    // ...but its posts are NOT flooded into the dropdown (browsed in the body).
    expect(blog?.children).toEqual([]);
  });

  it("AC-BLOG03.03 — a normal pillar still renders its two-level dropdown (ADR-0032)", () => {
    const pages: MenuPage[] = [
      page({ slug: "home", is_home: true }),
      page({ slug: "services", title: "Services", sort_order: 1 }),
      page({ slug: "web-design", title: "Web Design", parent_slug: "services", sort_order: 1 }),
      page({ slug: "seo", title: "SEO", parent_slug: "services", sort_order: 0 }),
    ];
    const tree = buildMenuTree(pages);

    const services = tree.find((n) => n.slug === "services");
    // Children present, in deterministic sort_order-then-slug order (unchanged).
    expect(services?.children.map((c) => c.slug)).toEqual(["seo", "web-design"]);
  });

  it("AC-BLOG03.03 — Providers (a module pillar with NO children) is unaffected", () => {
    // Providers is ALSO page_mode='module' but seeds no child pages. Suppressing
    // its (empty) children is a no-op → Providers renders exactly as before.
    const withoutSuppression = buildMenuTree([
      page({ slug: "home", is_home: true }),
      page({ slug: "providers", title: "Providers", sort_order: 1 }),
    ]);
    const withSuppression = buildMenuTree([
      page({ slug: "home", is_home: true }),
      page({ slug: "providers", title: "Providers", page_mode: "module", sort_order: 1 }),
    ]);
    // Byte-identical: a module pillar with no children looks the same as a plain
    // pillar with no children — a single link, no dropdown.
    expect(withSuppression).toEqual(withoutSuppression);
    expect(withSuppression.find((n) => n.slug === "providers")?.children).toEqual([]);
  });

  it("suppression is nav-only — buildMenu (top-level pillar list) still lists the module pillar", () => {
    const pages: MenuPage[] = [
      page({ slug: "home", is_home: true }),
      page({ slug: "blog", title: "Blog", page_mode: "module", sort_order: 1 }),
      page({ slug: "first-post", parent_slug: "blog" }),
    ];
    // The pillar itself is a header item (reachable at /blog); only its children
    // are suppressed from the dropdown.
    expect(buildMenu(pages).map((p) => p.slug)).toEqual(["blog"]);
  });
});
