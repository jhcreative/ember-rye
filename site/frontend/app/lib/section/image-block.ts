// The Image-block authoring model — BLOCKS-05 (ADR-0023 Decision 2 + ⟐).
//
// PURE model: the typed Image block the editor reads/writes, plus the closed set of
// build/validate functions the surface calls. There is NO HTML and NO React here, so
// the alt gate, the alt≠caption rule, and the xor-by-construction variant builders are
// proven in vitest-node, not only through the slow e2e.
//
// DOD-2 (no hand-mirrored types): `ImageBlock` is RE-EXPORTED from the generated
// OpenAPI union (`app/lib/api/types.gen`). If the backend `schemas/blocks.ImageBlock`
// changes (it already ships `title`/`caption`/`media_id`/`alt`/`gallery_name` + the
// `_exactly_one_source` validator), this alias changes with it — the editor cannot
// drift from the schema. We add nothing to the shape; we name the closed authoring
// vocabulary and mirror the edge gates own-UI (FORMS-02 — disable-until-valid, no
// silent failure), so the surface never POSTs an incoherent block.
//
// A full-width Image block is its OWN outer-stack block (`type:'image'`), distinct
// from a Section figure (`type:'figure'`, a Section *node*) — different altitudes,
// never the same node (ADR-0023 Decision 2 / AC-1). It carries the optional visible
// `title`/`caption` a Section float deliberately lacks.

import type { components } from "../api/types.gen";

// ── The generated contract shape (single source of truth) ─────────────────────
export type ImageBlock = components["schemas"]["ImageBlock"];

// The two authoring variants. The schema enforces xor {gallery_name, media_id} at the
// edge (422 on both/neither); the editor enforces it by CONSTRUCTION here so it can
// never even build an incoherent block. "inline" = a single media reference + required
// alt + optional title/caption; "gallery" = a name pointing at a pages.galleries
// binding (the shipped render is reused — no new gallery code, PP-8).
export const IMAGE_VARIANTS = ["inline", "gallery"] as const;
export type ImageVariant = (typeof IMAGE_VARIANTS)[number];

// How an inline single image sits in its slot (BACKLOG-0201, John 2026-09-22). `cover` is
// the uniform 3:2 crop and stays the default — no existing block changes shape; `contain`
// is the whole image at its natural aspect, capped at 60vh. The labels are the EDITOR's
// words, not the schema's: an author thinks "cropped" or "whole image", not object-fit.
export type ImageFit = ImageBlock["fit"];
export const DEFAULT_IMAGE_FIT: ImageFit = "cover";
export const IMAGE_FIT_OPTIONS: ReadonlyArray<{ value: ImageFit; label: string }> = [
  { value: "cover", label: "Cropped (3:2)" },
  { value: "contain", label: "Whole image" },
];

/** The fit a stored block renders with. A block saved before BACKLOG-0201 carries no
 *  `fit` key at all (the backend fills the default on read, but a draft built client-side
 *  from an older shape might not), so absent reads as the default — never as `contain`. */
export function fitOf(block: ImageBlock): ImageFit {
  return block.fit === "contain" ? "contain" : DEFAULT_IMAGE_FIT;
}

// A referenced gallery, summarised for the Image block's IN-EDITOR preview (BLOCKS-05,
// John 2026-07-10): once a gallery is chosen, the block shows its cover + title + count
// inline — the same contact-sheet cover language as the Images tab — instead of a bare
// name. Built from the live form's `pages.galleries` where the block picker is rendered;
// `coverMediaId` is the gallery's first placed image (null when empty).
export interface GalleryPreview {
  name: string;
  title: string;
  count: number;
  coverMediaId: string | null;
  /** Layout mode (slide / grid) → the GallerySummary badge. */
  layout?: string;
  /** The placed-image media UUIDs in order (cover first) — the Image block's read-only
   *  "additional images" preview shows these beyond the cover (John, 2026-07-10). */
  itemMediaIds: string[];
}

// Bounds mirror — the BLOCKS-01 edge contract (schemas/blocks: alt ≤300, title ≤120,
// caption ≤500). The editor refuses over-bound input with an own-UI message (FORMS-02)
// rather than a silent truncate, exactly the figure-insert posture.
export const MAX_IMAGE_ALT_LEN = 300;
export const MAX_IMAGE_TITLE_LEN = 120;
export const MAX_IMAGE_CAPTION_LEN = 500;

/** The discriminator of a Section node (`type:'figure'`) vs a page Image block
 *  (`type:'image'`). A guard the AC-1 separation test reads: an Image block is a page
 *  block, never a Section node, and never carries the float-only fields. */
export function isImageBlock(block: { type: string }): block is ImageBlock {
  return block.type === "image";
}

// ── Variant detection ──────────────────────────────────────────────────────────

/** Which variant a stored Image block is, from its set source. A coherent block sets
 *  exactly one of {gallery_name, media_id}; we read the source that is set. A
 *  gallery_name wins only when present (the schema guarantees not-both). A block with
 *  neither (an incoherent/empty draft) reports "inline" — the default authoring path
 *  the editor opens into. */
export function variantOf(block: ImageBlock): ImageVariant {
  return block.gallery_name ? "gallery" : "inline";
}

// ── The alt gate (AC-2) + alt≠caption (the gallery rule, ADR-0021) ─────────────

/**
 * Whether `alt` and `caption` are byte-identical after trim — the alt≠caption rule
 * (ADR-0021, carried to the Image block). Alt is the AT/SEO content description;
 * caption is the editorial line shown on the page. They serve different readers, so
 * they must not be the same text. Returns true on a CONFLICT (equal, both non-empty),
 * false when they differ or either is empty. The editor surfaces a true result as an
 * own-UI warning (never a silent accept); the e2e proves the surface shows it.
 */
export function altCaptionConflict(
  alt: string | null | undefined,
  caption: string | null | undefined,
): boolean {
  const a = (alt ?? "").trim();
  const c = (caption ?? "").trim();
  if (a === "" || c === "") return false;
  return a === c;
}

export interface InlineImageInput {
  media_id: string;
  alt: string;
  title?: string;
  caption?: string;
}

export type ImageBuildResult =
  | { ok: true; block: ImageBlock }
  | { ok: false; message: string };

/**
 * Build an inline-single Image block from a media reference + alt (+ optional
 * title/caption), or REFUSE with an own-UI message. The single construction path for
 * the inline variant — the editor calls it, so an inline Image block cannot enter the
 * stack without a real media reference AND a valid alt (AC-2: required, ≤300, distinct
 * from caption). Trims author text on accept; omits empty title/caption rather than
 * storing "" (PQ-5 honesty — an empty caption is no caption, not an empty figcaption).
 *
 * The built block sets `media_id` + `alt` and NEVER `gallery_name` — xor by
 * construction (AC-5): the editor cannot emit a both-set block.
 */
export function buildInlineImage(input: InlineImageInput): ImageBuildResult {
  const mediaId = (input.media_id ?? "").trim();
  if (mediaId.length === 0) {
    return { ok: false, message: "Choose an image to insert." };
  }
  const alt = (input.alt ?? "").trim();
  if (alt.length === 0) {
    return { ok: false, message: "Alt text is required — describe the image before inserting." };
  }
  if (alt.length > MAX_IMAGE_ALT_LEN) {
    return {
      ok: false,
      message: `Alt text is too long (${alt.length}/${MAX_IMAGE_ALT_LEN} characters).`,
    };
  }
  const title = (input.title ?? "").trim();
  if (title.length > MAX_IMAGE_TITLE_LEN) {
    return {
      ok: false,
      message: `Title is too long (${title.length}/${MAX_IMAGE_TITLE_LEN} characters).`,
    };
  }
  const caption = (input.caption ?? "").trim();
  if (caption.length > MAX_IMAGE_CAPTION_LEN) {
    return {
      ok: false,
      message: `Caption is too long (${caption.length}/${MAX_IMAGE_CAPTION_LEN} characters).`,
    };
  }
  if (altCaptionConflict(alt, caption)) {
    // The alt≠caption rule (ADR-0021): the AT description and the visible line must
    // differ. Refuse rather than store a duplicated pair — own-UI, never silent.
    return {
      ok: false,
      message:
        "Alt text and caption should differ — the caption is shown on the page; the alt describes the image for screen readers and search.",
    };
  }
  // xor by construction: media_id only, gallery_name omitted (AC-5).
  const block: ImageBlock = { type: "image", media_id: mediaId, alt, fit: DEFAULT_IMAGE_FIT };
  if (title) block.title = title;
  if (caption) block.caption = caption;
  return { ok: true, block };
}

/**
 * Build a gallery-reference Image block from a binding name. The reference variant —
 * `gallery_name` only, NEVER `media_id`/`alt` (xor by construction, AC-5; the
 * per-item alts live in the binding). Refuses an empty name with an own-UI message;
 * a name that doesn't resolve at render is handled honestly there (warn + skip, not a
 * 500 — the shipped dispatch), so this only gates the empty case.
 */
export function buildGalleryImage(galleryName: string): ImageBuildResult {
  const name = (galleryName ?? "").trim();
  if (name.length === 0) {
    return { ok: false, message: "Choose a gallery to place here." };
  }
  return { ok: true, block: { type: "image", gallery_name: name, fit: DEFAULT_IMAGE_FIT } };
}

/**
 * A placeholder inline Image block for a freshly-inserted Image (the variant chooser
 * mounts one, the editor fills it). It is INCOMPLETE on purpose (no media_id/alt yet)
 * — the same "open empty, fill in place" posture as a new Section's one empty line.
 * It is NOT publishable as-is; the editor's own-UI gate + the schema edge both refuse
 * a media-less inline block, so an empty draft never ships. We mark it inline so the
 * editor body opens the inline authoring form by default.
 */
export function emptyImageBlock(): ImageBlock {
  // An empty inline draft: no source set yet. The schema's xor validator would 422 a
  // neither-set block at PUBLISH/save-to-edge, which is correct — the editor gate keeps
  // the author filling it before that. We never POST this shape uncompleted.
  return { type: "image", fit: DEFAULT_IMAGE_FIT };
}
