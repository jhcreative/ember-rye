// The SECTION label a module item's page chrome carries (2026-07-30 refinement).
//
// An ordinary page renders its OWN title in the column (.tlr-page-title-display).
// A module ITEM — a blog post under `/blog` — is not an ordinary page: its title is the
// post's, and rolling it into the chrome line reads as if the site were named after the
// post you happen to be on. The band instead names the SECTION the item belongs to, and
// the item's title stays in its own column where it was written.
//
// The label is the PILLAR PAGE'S TITLE, never a hardcoded "Blog": the operator names that
// page (a client may call it Journal, Notes, News), and one source for a name is the same
// discipline `site_title` follows. It is resolved from the nav the root loader already
// fetched — no extra request, and it cannot disagree with what the nav says.

/** The slug+title pairs a nav set carries (structurally satisfied by MenuNode/MenuChild). */
export interface SectionPage {
  slug: string;
  title: string;
}

/**
 * The section label for an item whose pillar is `parentSlug`, or null when it resolves to
 * nothing usable.
 *
 * Null is a real answer, not a failure to be papered over: a pillar that is in no nav set
 * (nav_area 'private'), or one with a blank title, gives the chrome NOTHING honest to show,
 * and the caller falls back to the ordinary docked-title behaviour. The slug is deliberately
 * NOT a fallback — it is a URL fragment, not a name, and "our-story" in the chrome line is
 * worse than the title that was there before (PQ-5).
 *
 * Sets are searched in order and the first slug match wins; a page appears in exactly one
 * nav set, so the order only decides an impossible tie.
 */
export function sectionLabelOf(
  parentSlug: string | null | undefined,
  ...sets: readonly (readonly SectionPage[] | null | undefined)[]
): string | null {
  if (!parentSlug) return null;
  for (const set of sets) {
    if (!set) continue;
    const hit = set.find((p) => p.slug === parentSlug);
    const title = hit?.title?.trim();
    if (title) return title;
  }
  return null;
}
