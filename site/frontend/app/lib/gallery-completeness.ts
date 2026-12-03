/**
 * Gallery rows → the PUT-body bindings, pruned to only what's complete enough to save
 * (PQ-21, at the save boundary).
 *
 * Extracted from `routes/workbench.$slug.tsx` (2026-08-21) so this is TESTED — the same
 * move `lib/feed-completeness.ts` made for feeds, for the same reason: the predicate used
 * to live inline in the route/component tree, which vitest can't reach (node-only,
 * `.test.ts` only — no component tooling in this app, see
 * `reference_no_component_test_tooling`), so nothing gated it.
 *
 * ## Why this exists — the bug this module is the regression test for
 *
 * A gallery persists only with a non-empty, SLUG-SHAPED `name` (it's the `{{gallery.NAME}}`
 * token; an unaddressable or malformed binding 422s on the backend, `GalleryBinding.name`,
 * schemas/galleries.py, `pattern=SLUG_REGEX` reused directly from `core.pages.SLUG_REGEX`)
 * AND at least one item with BOTH a `media_id` and `alt`. The pruning was never broken for
 * the presence half of that rule. What was missing was any UI signal — first for an EMPTY
 * name (fixed 2026-08-21, same day, above), and separately for a name that's present but the
 * WRONG SHAPE (John typed "Partners", then "Test" — any name that isn't
 * `^[a-z0-9][a-z0-9-]*$` fails the same way): an item missing `alt` gets an in-editor "Alt
 * needed" flag (GalleriesEditor), but a gallery whose name capitalizes or spaces got none —
 * the backend's `Save failed (HTTP 422). (galleries.1.name: String should match pattern
 * '^[a-z0-9][a-z0-9-]*$')` was the ONLY signal, shown verbatim to a non-technical author.
 * Reproduced live against bloom-v0931 (2026-08-21): because galleries save as ONE array in
 * ONE PUT (the master page form, or the site-level registry), a single shape-invalid name
 * 422s the ENTIRE request — so an unrelated, valid edit to a DIFFERENT already-named gallery
 * (e.g. adding a second image to "event-recap") silently stopped saving too, for as long as
 * the other gallery's name stayed invalid. Confirmed via `/api/site-settings`: the new image
 * only persisted once the sibling gallery's name was corrected to a valid slug — not a
 * second, distinct bug, just this same one's blast radius.
 *
 * Fix: `isNamedGalleryRow` now requires slug SHAPE, not just presence — a shape-invalid name
 * is pruned at the save boundary exactly like an empty one (dropped, not submitted), so it
 * can never re-422 the whole array. `galleryNameError` gives `GalleriesEditor` the matching
 * inline message, reusing `isValidSlug` (SLUG_REGEX) from `reserved-slugs.ts` verbatim — the
 * SAME shape check the RENAME-01 page-slug field already established the pattern for
 * (`renameSlugError`, `lib/page-rename.ts`). Unlike a page slug, a gallery name has no
 * reserved-word list (it's a template-token key, not a URL route) — so only shape is
 * checked, not `RESERVED_SLUGS`.
 *
 * Types here are STRUCTURAL (not imported from the route), so this module never depends on
 * a route — the same discipline `feed-completeness.ts` documents.
 */

import { isValidSlug } from "./reserved-slugs";

export type GalleryItemCompletenessRow = {
  media_id: string;
  alt: string;
  caption: string;
  keywords: string[];
  href: string;
  credit: string;
};

export type GalleryCompletenessRow = {
  name: string;
  title: string;
  layout: string;
  lightbox: boolean;
  aspect?: string; // BACKLOG-0499; absent on a row built before it, which then sends none
  items: GalleryItemCompletenessRow[];
};

/** A gallery ITEM is complete once it has both a chosen image and its required alt text —
 *  alt is an accessibility requirement (screen readers, search), not decoration. */
export function isCompleteGalleryItem(it: GalleryItemCompletenessRow): boolean {
  return (it.media_id ?? "").trim().length > 0 && (it.alt ?? "").trim().length > 0;
}

/** A gallery is nameABLE (and therefore saveable) once it has a non-empty, SLUG-SHAPED
 *  `name` — the slug a `{{gallery.NAME}}` placeholder or an Image block references, and the
 *  exact shape the backend's `pattern=SLUG_REGEX` enforces (schemas/galleries.py). Title,
 *  layout, and lightbox are cosmetic; name is the one field with no usable default AND a
 *  hard shape constraint the author can't see by looking at the field. `isValidSlug` already
 *  rejects "" (the regex requires a first char), so this one check covers both the empty
 *  case and the wrong-shape case (e.g. "Partners", "Test" — anything not
 *  `^[a-z0-9][a-z0-9-]*$`). */
export function isNamedGalleryRow(g: GalleryCompletenessRow): boolean {
  return isValidSlug((g.name ?? "").trim());
}

/** Inline UI message for the "Gallery N name" field — shape only (a gallery name has no
 *  reserved-word list; it's a template-token key, not a URL route, so `RESERVED_SLUGS`
 *  doesn't apply here the way it does to a page slug). Returns undefined for an empty name
 *  (that's the separate, higher-priority "Name required" flag already in GalleriesEditor)
 *  and for an acceptable shape — only a PRESENT-but-wrong-shape value gets this message. */
export function galleryNameError(name: string): string | undefined {
  const trimmed = (name ?? "").trim();
  if (!trimmed) return undefined;
  if (!isValidSlug(trimmed)) {
    return "Lowercase letters, numbers, and hyphens only — must start with a letter or number.";
  }
  return undefined;
}

// Form GalleryRow[] → the PUT-body bindings — reconciled to the full set, normalizing "" to
// omitted so optional fields store as null (honest, not blank). Backend re-validates each
// binding (slug name, alt≠caption, safe href, caps) and 422s a bad one verbatim (C-3). Shared
// by the page save boundary (`workbench.$slug.tsx`) and the site-level registry's save
// (`workbench.content.galleries.tsx`, BIND-01) so an unnamed or itemless binding is dropped
// rather than saved half-finished, in both places.
export function galleryRowsToBindings(
  rows: GalleryCompletenessRow[],
): Record<string, unknown>[] {
  return rows
    // Drop incomplete OR malformed galleries at the save boundary: an empty-name binding
    // can't be referenced ({{gallery.name}}) and a wrong-shape one 422s (name min_length 1,
    // pattern=SLUG_REGEX) — either 422s the WHOLE array, not just this row, since galleries
    // save as one list in one PUT. A half-added or mistyped gallery is not finished work, so
    // it's dropped rather than blocking every other gallery's autosave — mirrors the Section
    // coercion. See `isNamedGalleryRow` above for why the UI now flags this rather than
    // letting it fail silently.
    .filter(isNamedGalleryRow)
    .map((g) => ({
      name: g.name.trim(),
      title: g.title.trim() || undefined,
      layout: g.layout,
      lightbox: g.lightbox,
      ...(g.aspect ? { aspect: g.aspect } : {}),
      // POLICY (John, 2026-07-09): only COMPLETE items persist — a media reference AND alt
      // (required for a11y; the backend 422s on either missing). An item still missing
      // either is work-in-progress: it stays in the editor (flagged "Alt needed") but is not
      // yet saved, so autosave never 422s. Mirrors incomplete feeds.
      items: g.items
        .filter(isCompleteGalleryItem)
        .map((it) => {
          const keywords = it.keywords.map((k) => k.trim()).filter(Boolean);
          return {
            media_id: it.media_id,
            alt: it.alt,
            caption: it.caption.trim() || undefined,
            keywords: keywords.length ? keywords : undefined,
            href: it.href.trim() || undefined,
            credit: it.credit.trim() || undefined,
          };
        }),
    }))
    // POLICY (John, 2026-07-09): NEVER save an empty gallery. A binding left with no
    // complete items has nothing to render and would clutter (or 422) — drop it here, not
    // just in seed data. It stays in the editor until it earns an item.
    .filter((g) => g.items.length > 0);
}
