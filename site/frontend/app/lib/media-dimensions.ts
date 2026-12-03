// Intrinsic media dimensions → a public `<img>`'s reserved box (BACKLOG-0111, 0201).
//
// TWO SIDECARS FEED THIS, ONE SHAPE. `/api/site-settings`'s `media_dimensions` carries the
// gallery registry's media (MEDIA-DIM, the logo wall); `PageRead.media_dimensions` carries
// the media a page's own blocks render at their natural shape (0201's "whole image" Image
// block, and 0111's Section figure). Both are `media id -> {width, height}`, both leave an
// unknown id ABSENT rather than zero, and both come out of one bounded backend lookup
// (`core/media_dimensions.py`).
//
// WHY THE INTRINSIC PAIR, NOT THE RENDITION'S. A `?w=` / `?h=` rendition preserves the
// source's aspect, so the source's own pair IS the ratio the browser needs, exactly, with no
// rounding drift — and it does not change when a srcset ladder does. Only the ratio is
// consumed: every producer's CSS still sets the size, and the attributes give the browser the
// one thing CSS cannot — the height of a box whose bytes have not arrived.
//
// ONE COERCION, THREE CONSUMERS. The logo wall, the contain Image block and the Section figure
// each carried their own copy of Orly's F-4 guard until 2026-09-22; a guard with three
// definitions is the drift MEDIA-DIM's review already paid for once. It lives here now.

/**
 * `media_id -> intrinsic pixel size`. Ids whose dimensions are unknown are ABSENT, never
 * zero — so the test is presence, and an unknown image renders exactly as it did before.
 */
export type MediaDimensionMap = Record<string, { width: number; height: number }>;

/**
 * The intrinsic pair for `mediaId`, coerced — or `null` when it is unknown or unusable.
 *
 * COERCED, NOT INTERPOLATED RAW (Orly, F-4). Every sibling attribute a producer emits goes
 * through `escapeHtml`; these are numbers and would be safe only while every upstream writer
 * is Pydantic over an int4 column. `| 0` makes them structurally incapable of carrying markup
 * whatever the map ever holds, and a non-positive pair is dropped rather than written as
 * `width="-1"` into real markup.
 *
 * Looked up by the id as authored and by its lowercase form: the backend keys the sidecars
 * by the canonical (lowercase) UUID string, while a block stores whatever the editor wrote.
 */
export function intrinsicOf(
  mediaId: string,
  dims: MediaDimensionMap | undefined,
): { w: number; h: number } | null {
  const size = dims?.[mediaId] ?? dims?.[mediaId.toLowerCase()];
  const w = Number(size?.width) | 0;
  const h = Number(size?.height) | 0;
  return size && w > 0 && h > 0 ? { w, h } : null;
}

/** The `width="…" height="…" ` attribute pair (trailing space included), or `""`. */
export function intrinsicSizeAttrs(
  mediaId: string,
  dims: MediaDimensionMap | undefined,
): string {
  const size = intrinsicOf(mediaId, dims);
  return size ? `width="${size.w}" height="${size.h}" ` : "";
}
