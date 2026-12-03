// BACKLOG-0147 — `data-page-slug` on <main>, from the leaf route's loader data.

import { describe, expect, it } from "vitest";

import { documentPageSlug } from "./hero-mode";

const m = (data: unknown) => [{ data: {} }, { data }];

describe("documentPageSlug", () => {
  it("reads the rendered page's slug from the leaf loader data", () => {
    expect(documentPageSlug(m({ slug: "speaker" }))).toBe("speaker");
    expect(documentPageSlug(m({ slug: "blog/why-we-blend" }))).toBe(
      "blog/why-we-blend",
    );
  });

  it("is null on a document that is not a page", () => {
    expect(documentPageSlug(m(undefined))).toBeNull();
    expect(documentPageSlug(m({ pages: [] }))).toBeNull();
    expect(documentPageSlug([])).toBeNull();
  });

  it("stamps only a slug-shaped string", () => {
    expect(documentPageSlug(m({ slug: 42 }))).toBeNull();
    expect(documentPageSlug(m({ slug: "" }))).toBeNull();
    expect(
      documentPageSlug(m({ slug: 'x" onmouseover="alert(1)' })),
    ).toBeNull();
    expect(documentPageSlug(m({ slug: "/leading" }))).toBeNull();
  });
});
