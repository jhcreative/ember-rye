// pageViewUrl — where "View" goes, for a page being edited.
//
// Extracted when the Page tab grew its own View link beside the one the Content tab has
// carried since 2026-07-04 (Cesar, merge gate 2026-08-04). Two copies of a routing rule is
// one copy too many (PQ-4): the rule has three cases and every one of them is a decision
// someone could get subtly wrong in a second place — home, a child under its pillar, and a
// top-level page.
//
// It also makes the rule TESTABLE. There is no component-test tooling in this package
// (vitest runs node-only, `.test.ts` only), so logic left inline in a route is reachable
// only through a browser. Pure functions in `app/lib` are the way anything here gets a test.
//
// ?preview=1 IS NOT DECORATION (D-03). The public read gate is `preview AND authenticated`,
// not cookie-presence, so a DRAFT 404s without it. Home is always published and carries the
// flag anyway: the author should see the same page whichever row they came from, rather than
// one URL shape for drafts and another for live pages.

/** The fields of the loaded page this rule reads. Structural, not the whole `PageRead` —
 *  the function has no business with the rest of it, and a narrow input is a narrow test. */
export interface ViewablePage {
  slug: string;
  is_home: boolean;
  /** The parent this page is written under, or null for a top-level page. */
  _parentForWrite: string | null;
}

/** The public URL for a page, in preview mode. Home is the site root; a child routes under
 *  its pillar (`/pillar/slug`); everything else is top-level (`/slug`). */
export function pageViewUrl(page: ViewablePage): string {
  if (page.is_home) return "/?preview=1";
  if (page._parentForWrite) return `/${page._parentForWrite}/${page.slug}?preview=1`;
  return `/${page.slug}?preview=1`;
}
