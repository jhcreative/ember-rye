import { describe, expect, it } from "vitest";

import { pageViewUrl } from "./page-view-url";

// The three cases the rule has, plus the one property that holds across all of them.
describe("pageViewUrl", () => {
  it("sends home to the site root", () => {
    expect(pageViewUrl({ slug: "home", is_home: true, _parentForWrite: null })).toBe(
      "/?preview=1",
    );
  });

  it("routes a child UNDER its pillar", () => {
    expect(
      pageViewUrl({ slug: "billie-night", is_home: false, _parentForWrite: "our-story" }),
    ).toBe("/our-story/billie-night?preview=1");
  });

  it("routes a top-level page at the root", () => {
    expect(pageViewUrl({ slug: "our-story", is_home: false, _parentForWrite: null })).toBe(
      "/our-story?preview=1",
    );
  });

  // is_home WINS over a parent slug. A home page cannot be a child, but the loader builds
  // `_parentForWrite` from a list row rather than from the home flag, so the two could
  // disagree — and if they ever do, the answer is the site root, not "/x/home".
  it("prefers home over a stale parent", () => {
    expect(pageViewUrl({ slug: "home", is_home: true, _parentForWrite: "somewhere" })).toBe(
      "/?preview=1",
    );
  });

  // D-03: without ?preview=1 a DRAFT 404s, because the public read gate is
  // `preview AND authenticated`. Every branch carries it — that is the point of the rule.
  it("carries the preview flag on every branch", () => {
    const pages = [
      { slug: "home", is_home: true, _parentForWrite: null },
      { slug: "child", is_home: false, _parentForWrite: "pillar" },
      { slug: "top", is_home: false, _parentForWrite: null },
    ];
    for (const p of pages) expect(pageViewUrl(p)).toContain("?preview=1");
  });
});
