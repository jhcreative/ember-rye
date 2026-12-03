// Form-friendly gallery rows and the stored-binding → row seed. Moved verbatim from
// routes/workbench.$slug.tsx on the v0.9.98 lane (BACKLOG-0233's length ratchet: the move pays for
// the lines 0257's bounded fetches added to that route). The route re-exports every name, so each
// existing `from "./workbench.$slug"` import keeps working.

import type { PageRead } from "./api.server";
import { gridAspectOf, type GridAspect } from "./grid-aspect";

// Max gallery bindings editable per page (matches backend MAX_GALLERIES_PER_PAGE).
// "Mostly one per page" (ADR-0021) — bounded so a page can't fan out unboundedly.
export const MAX_GALLERY_ROWS = 4;

// Form-friendly gallery shapes: strings (not str|null) and real arrays, so the
// controls bind cleanly. Empty strings are normalized to omitted/null on save (the
// action), so the backend stores honest nulls rather than blanks.
export type GalleryItemRow = {
  media_id: string;
  alt: string;
  caption: string;
  keywords: string[];
  href: string;
  credit: string;
};
export type GalleryLayout = "slide" | "grid" | "logos";
export type GalleryRow = {
  name: string;
  title: string;
  layout: GalleryLayout;
  lightbox: boolean;
  aspect: GridAspect; // BACKLOG-0499; a stored null seeds as "4:3", which renders the same
  items: GalleryItemRow[];
  /** The server's stamp (BACKLOG-0301), or a local one on a row added in this view. Ordering
   *  only: `galleryRowsToBindings` never sends it. Absent on a row that predates 0301. */
  created_at?: string;
};

type StoredGalleryBinding = NonNullable<PageRead["galleries"]>[number];

// Seed a form GalleryRow from a stored binding — the same shape both the page load and
// BIND-01's site-level registry load use (extracted 2026-08-17 so the two can't drift).
export function seedGalleryRow(g: StoredGalleryBinding): GalleryRow {
  return {
    name: g.name,
    title: g.title ?? "",
    layout: (g.layout ?? "slide") as GalleryLayout,
    lightbox: g.lightbox ?? true,
    aspect: gridAspectOf(g.aspect),
    items: (g.items ?? []).map((it) => ({
      media_id: it.media_id,
      alt: it.alt,
      caption: it.caption ?? "",
      keywords: it.keywords ?? [],
      href: it.href ?? "",
      credit: it.credit ?? "",
    })),
    ...(g.created_at ? { created_at: g.created_at } : {}),
  };
}
