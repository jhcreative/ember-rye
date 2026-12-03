import { describe, expect, it } from "vitest";

import { sectionLabelOf } from "./section-label";

const HEADER = [
  { slug: "blog", title: "Blog", children: [] },
  { slug: "visit", title: "Visit", children: [] },
];
const FOOTER = [{ slug: "notes", title: "Field Notes" }];

describe("sectionLabelOf", () => {
  it("resolves the pillar's OWN title, not its slug", () => {
    expect(sectionLabelOf("blog", HEADER, FOOTER)).toBe("Blog");
  });

  it("follows an operator rename — the title is the one source", () => {
    const renamed = [{ slug: "blog", title: "Journal", children: [] }];
    expect(sectionLabelOf("blog", renamed)).toBe("Journal");
  });

  it("finds a pillar that lives in the footer nav", () => {
    expect(sectionLabelOf("notes", HEADER, FOOTER)).toBe("Field Notes");
  });

  it("is null for a top-level page (no parent)", () => {
    expect(sectionLabelOf(null, HEADER, FOOTER)).toBeNull();
    expect(sectionLabelOf(undefined, HEADER, FOOTER)).toBeNull();
  });

  it("is null when the pillar is in no nav set — never falls back to the slug", () => {
    expect(sectionLabelOf("private-pillar", HEADER, FOOTER)).toBeNull();
  });

  it("is null for a blank/whitespace title rather than an empty label", () => {
    expect(sectionLabelOf("blog", [{ slug: "blog", title: "   " }])).toBeNull();
  });

  it("tolerates absent nav sets", () => {
    expect(sectionLabelOf("blog", null, undefined)).toBeNull();
    expect(sectionLabelOf("blog", null, HEADER)).toBe("Blog");
  });
});
