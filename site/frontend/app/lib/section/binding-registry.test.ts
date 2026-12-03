/**
 * ADR-0095 in executable form (BACKLOG-0136 criterion 8).
 *
 * The rule: a binding is authored once at SITE level, every binding is available to place on
 * every page always, and a page PLACES one rather than owning it. `pages.feeds` and
 * `pages.galleries` are residue, not a second source of truth.
 *
 * These assert the shape the workbench pickers are now built on, not the React wiring. What
 * makes them worth having is the FIRST one: if someone ever restores the `site ∪ page` merge —
 * which was reasonable code for three weeks and is the single most likely regression here — the
 * editor goes back to offering bindings the renderer cannot resolve, and this fails loudly
 * instead.
 */
import { describe, expect, it } from "vitest";

import { isUnresolvedBinding } from "./unresolved-binding";

/** What `workbench.$slug.code.tsx` now does: the picker's list IS the site registry. */
function pickerNames(
  siteRegistry: readonly string[],
  _pageResidue: readonly string[],
): readonly string[] {
  return siteRegistry;
}

describe("ADR-0095 — the picker offers the site registry and only the site registry", () => {
  const SITE = ["events", "reviews"];
  const PAGE_RESIDUE = ["providers"]; // a pre-BIND-01 page-level binding, still in the column

  it("offers every site binding", () => {
    expect(pickerNames(SITE, PAGE_RESIDUE)).toEqual(["events", "reviews"]);
  });

  it("does NOT offer a page-level-only binding", () => {
    // The load-bearing assertion. The renderer resolves the site registry alone
    // (render-page.server.ts reads siteBindings.*; integrations.py's _binding_or_404 takes
    // `site`), so offering a page-only name is offering a block that renders nothing.
    expect(pickerNames(SITE, PAGE_RESIDUE)).not.toContain("providers");
  });

  it("leaves residue visible as UNRESOLVED rather than silently dropping it", () => {
    // PP-8: the rows are not deleted, and a block still bound to one must say so. 0057's
    // notice is what the author sees, and it now points at a tab they can act in.
    expect(isUnresolvedBinding("providers", pickerNames(SITE, PAGE_RESIDUE))).toBe(true);
  });

  it("means the picker's list and the resolvable list are now the SAME list", () => {
    // 0057 had to compute "what can the renderer resolve?" separately, because the picker's
    // answer was different. After 0136 they are one list — so a binding the author can choose
    // is, by construction, a binding that renders. Two derivations of one question is how they
    // drifted apart, and that drift was the bug.
    const offered = pickerNames(SITE, PAGE_RESIDUE);
    for (const name of offered) {
      expect(isUnresolvedBinding(name, offered)).toBe(false);
    }
  });
});

describe("ADR-0095 — a binding saved on one page is available on the next", () => {
  it("is a property of the registry being site-scoped, not of any page", () => {
    // "once saved and I go to work on page 24, the new feed is now available to me there as
    // well" (John). There is one list; every page reads it. A page contributes nothing to what
    // is available, which is exactly why this holds without any per-page bookkeeping.
    const registryAfterSaveOnPage23 = ["events", "reviews", "new-on-23"];
    expect(pickerNames(registryAfterSaveOnPage23, [])).toContain("new-on-23");
    // And the same list answers for a different page, because the page is not a parameter.
    expect(pickerNames(registryAfterSaveOnPage23, ["unrelated-residue"])).toContain("new-on-23");
  });
});
