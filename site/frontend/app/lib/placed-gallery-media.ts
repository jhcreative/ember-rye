// Which media a NAMED set of the page's gallery bindings uses (ECOM-GAL-01).
//
// The Images pane's "On this page" filter answers a question with two independent sources.
// One is the media LINK ROWS (`/api/media/by-page`) — an explicit attach the author made in
// that pane. The other is membership of a gallery the page actually renders, which is not
// an attach at all: the author put the image in a gallery, and a module put that gallery on
// the page. Both are honestly "on this page", and a filter that showed only the first would
// hide a product's own photographs from the pane that exists to show them.
//
// UNION AT THE FILTER, NOT AN IMPLICIT ATTACH. It would be easy to write link rows when an
// image joins a chosen gallery, and it would be wrong: the write is invisible, and removing
// the image from the gallery later leaves an orphan row nobody knows to clean up. Deriving
// the answer at read time means it is always current and there is nothing to reconcile.
// The attach/detach CONTROL therefore still keys on the real link rows — an image that is
// here only via a gallery still honestly offers "Add to page".
//
// Pure and dependency-free so it is testable without a DOM: `frontend-react` has no jsdom
// and no component-test tooling, so logic left inside a `.tsx` is testable only through
// Docker.

/** The gallery shape this reads — structural, so both the editor's form rows and the API's
 *  bindings satisfy it without either type crossing into the other. */
export interface GalleryLike {
  name?: string | null;
  items?: readonly { media_id?: string | null }[] | null;
}

/**
 * Every media id used by the bindings named in `names`, in binding then item order, with
 * duplicates collapsed.
 *
 * A name with no matching binding contributes nothing rather than throwing: the caller's
 * two inputs come from different places (a module's stored config, the live form) and can
 * legitimately disagree for a moment — mid-edit, an author who renames a gallery has a
 * module pointer that no longer resolves, and the honest response is to show nothing extra,
 * not to crash the Images tab. Items with no media chosen yet are skipped for the same
 * reason (PQ-21 — an incomplete row is not yet a thing that is on the page).
 */
export function mediaIdsInGalleries(
  galleries: readonly GalleryLike[] | null | undefined,
  names: readonly string[] | null | undefined,
): string[] {
  if (!galleries?.length || !names?.length) return [];
  const wanted = new Set(names);
  const ids = new Set<string>();
  for (const gallery of galleries) {
    if (!gallery?.name || !wanted.has(gallery.name)) continue;
    for (const item of gallery.items ?? []) {
      const id = item?.media_id;
      if (id) ids.add(id);
    }
  }
  return [...ids];
}
