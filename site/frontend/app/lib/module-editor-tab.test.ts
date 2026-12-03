// ECOM-REV-02 — the editor-side review-target predicate. The same `reviewTarget` a module
// declares for the public page ("Add your review") decides the editor's Reviews tab; this
// pins that it reads the sanitized EDITOR view and gates on the child-page rule.
import { describe, expect, it } from "vitest";
import type { ModuleEntry, ModuleRegistry } from "../modules/types";
import { isReviewTarget, type EditorTabCorePage } from "./module-editor-tab";

const dummy = (() => null) as unknown as ModuleEntry["Component"];
const registry: ModuleRegistry = {
  shop: { Component: dummy, reviewTarget: (view) => view.parentSlug === "shop" },
  blog: { Component: dummy }, // declares nothing — a post page never gets the tab
};

const page = (overrides: Partial<EditorTabCorePage>): EditorTabCorePage => ({
  id: "00000000-0000-0000-0000-000000000001",
  slug: "rockstar-woman",
  title: "Rockstar Woman",
  page_mode: "navigation",
  parent_slug: "shop",
  ...overrides,
});

describe("isReviewTarget (ECOM-REV-02)", () => {
  it("is true for a child of the pillar a module claims", () => {
    expect(isReviewTarget(registry, page({}))).toBe(true);
  });
  it("is false for a child of a pillar no module claims, and for a top-level page", () => {
    expect(isReviewTarget(registry, page({ parent_slug: "blog" }))).toBe(false);
    expect(isReviewTarget(registry, page({ parent_slug: null }))).toBe(false);
  });
  it("reads the editor's resolved parent over the stale field, as claims do", () => {
    expect(isReviewTarget(registry, page({ parent_slug: "blog", _parentForWrite: "shop" }))).toBe(true);
  });
  it("is false with no module installed at all (the template baseline)", () => {
    expect(isReviewTarget({}, page({}))).toBe(false);
  });
});
