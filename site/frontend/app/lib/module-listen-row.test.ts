// BACKLOG-0310 — the editor's side of `leadListenRow` reads the same view the renderer's does,
// with the blog's declaration (modules/blog/frontend-react/index.ts — mirrored here, because a
// module entry imports React from outside this package's node_modules): a FEATURE post (child of
// /blog carrying a tag flagged `feature_layout`, BACKLOG-0403) has a listen row; a general post,
// the /blog pillar itself, a top-level page and a product do not.
import { describe, expect, it } from "vitest";
import type { ModuleEntry, ModuleRegistry } from "../modules/types";
import { hasLeadListenRow, type EditorTabCorePage } from "./module-editor-tab";
import { carriesFeatureLayout } from "./feature-layout";

const FLAGGED = { slug: "podcast", name: "Podcast", feature_layout: true };
const PLAIN = { slug: "events", name: "Events", feature_layout: false };

const page = (overrides: Partial<EditorTabCorePage>): EditorTabCorePage => ({
  id: "00000000-0000-0000-0000-000000000001",
  slug: "episode-12",
  title: "Episode 12",
  page_mode: "navigation",
  parent_slug: "blog",
  tags: [FLAGGED],
  ...overrides,
});

describe("hasLeadListenRow (BACKLOG-0310 / BACKLOG-0403)", () => {
  const dummy = (() => null) as unknown as ModuleEntry["Component"];
  const registry: ModuleRegistry = {
    blog: {
      Component: dummy,
      leadListenRow: (view) => view.parentSlug === "blog" && view.featureLayout,
    },
    shop: { Component: dummy },
  };
  it("is true for a feature post, by the blog declaration", () => {
    expect(hasLeadListenRow(registry, page({}))).toBe(true);
    expect(hasLeadListenRow(registry, page({ tags: [PLAIN, FLAGGED] }))).toBe(true);
    expect(
      hasLeadListenRow(
        registry,
        page({ parent_slug: "shop", _parentForWrite: "blog" }),
      ),
    ).toBe(true);
  });
  it("is false for a general post: no tags, unflagged tags, or tags the page never sent", () => {
    expect(hasLeadListenRow(registry, page({ tags: [] }))).toBe(false);
    expect(hasLeadListenRow(registry, page({ tags: [PLAIN] }))).toBe(false);
    expect(hasLeadListenRow(registry, page({ tags: undefined }))).toBe(false);
    expect(hasLeadListenRow(registry, page({ tags: null }))).toBe(false);
  });
  it("is false for a top-level page, the pillar itself, and another pillar's child", () => {
    expect(hasLeadListenRow(registry, page({ parent_slug: null }))).toBe(false);
    expect(
      hasLeadListenRow(
        registry,
        page({ slug: "blog", parent_slug: null, page_mode: "module" }),
      ),
    ).toBe(false);
    expect(hasLeadListenRow(registry, page({ parent_slug: "shop" }))).toBe(
      false,
    );
  });
  it("is false with no module installed (the template baseline)", () => {
    expect(hasLeadListenRow({}, page({}))).toBe(false);
  });
});

describe("carriesFeatureLayout (BACKLOG-0403)", () => {
  it("is true iff some tag is flagged true; null / absent / false are off", () => {
    expect(carriesFeatureLayout([FLAGGED])).toBe(true);
    expect(carriesFeatureLayout([PLAIN, FLAGGED])).toBe(true);
    expect(carriesFeatureLayout([PLAIN])).toBe(false);
    expect(carriesFeatureLayout([{ feature_layout: null }, {}])).toBe(false);
    expect(carriesFeatureLayout([])).toBe(false);
    expect(carriesFeatureLayout(null)).toBe(false);
    expect(carriesFeatureLayout(undefined)).toBe(false);
  });
});
