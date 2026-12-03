// The feature cover's renditions (BACKLOG-0504): the candidates its `srcset` offers.
//
// The cover used to offer 400w and 900w, right for the 400px fold and wrong the moment the cover
// is drawn wider: a 3x phone (a ~360px cover wants ~1080 device pixels) or a wider layout got the
// 900w file upscaled, and the photograph is the product. CSS cannot add a candidate, so no site
// layer could fix it.
//
// THE LADDER is the widths the media library already renders on the `?w=` path
// (`ALLOWED_VARIANT_WIDTHS`, core/images.py): 400, 600, 900, 1600. Nothing wider: the ticket's
// 1200 and 2400 are not in that allowlist, and an unlisted width does not fail, it serves the
// ORIGINAL behind a URL that reads like a rendition (media-url.ts). Widening the allowlist is
// Orly's cache bound and its own decision (test_media_variant_allowlist.py).
//
// NEVER PAST ITS OWN PIXELS. When the source's width is known, a rung wider than the source is
// left out (the serve path would hand back the original under a descriptor it cannot honour),
// and the original itself joins at its true width when it sits between two rungs, below 1600: a
// 1200px source offers 400, 600, 900 and the original at 1200w. When the width is NOT known, the
// candidates are exactly the 400w/900w pair the cover always had: nothing is claimed that the
// file might not hold.
//
// `sizes` is the layout's to state (index.ts); this file only says what can be fetched.
import { mediaSrc, responsiveSrc } from "../../lib/media-url";

/** The library's renditions, smallest first. Each is in `ALLOWED_VARIANT_WIDTHS`. */
export const COVER_RENDITION_WIDTHS = [400, 600, 900, 1600] as const;
/** The pair offered when the source's width is unknown: the cover's candidates before 0504. */
const UNKNOWN_SOURCE_WIDTHS = [400, 900] as const;

/** The cover's `srcset`, for a media id and its source width (null when unknown). */
export function coverSrcSet(
  mediaId: string,
  sourceWidth: number | null,
): string {
  if (sourceWidth === null) {
    return UNKNOWN_SOURCE_WIDTHS.map(
      (w) => `${responsiveSrc(mediaId, w)} ${w}w`,
    ).join(", ");
  }
  const rungs = COVER_RENDITION_WIDTHS.filter((w) => w <= sourceWidth);
  const parts = rungs.map((w) => `${responsiveSrc(mediaId, w)} ${w}w`);
  const top = COVER_RENDITION_WIDTHS[COVER_RENDITION_WIDTHS.length - 1];
  // The original between rungs (or below the first): offered at its own width, never stretched.
  if (
    sourceWidth < top &&
    !rungs.includes(sourceWidth as (typeof rungs)[number])
  ) {
    parts.push(`${mediaSrc(mediaId)} ${sourceWidth}w`);
  }
  return parts.join(", ");
}
