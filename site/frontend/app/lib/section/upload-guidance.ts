// BLOCKS-07 — contextual upload guidance (the single source of truth).
//
// The upload UI tells the author the RECOMMENDED MINIMUM source width, contextual
// to how the image will be drawn (the interaction model §9). This module is the
// ONE place those numbers live, and the ONE place the honest copy is phrased — a
// context in, a number/string out (pure; unit-tested, no DOM).
//
// Why the numbers (traceable to §9, NOT magic — AC-2):
//   • A full-width Image block (BLOCKS-05) is drawn up to the 1080 image-rich cap.
//     A crisp retina render is ×2 → ~2160px source.
//   • A Section float (BLOCKS-04) tops out at the 600 desktop float. ×2 → ~1200px —
//     a float needs far less than a full-width image.
//   • A general/library upload has no use-context, so we advise a sensible floor:
//     ×2 of the 900 full-width-text serve (the largest *resized* rendition in §9) →
//     ~1800px. Enough for a crisp content image at common sizes, distinct from both
//     the demanding full-width retina case (2160) and the small float (1200).
//
// The honesty rule (AC-3, PQ-5): the system NEVER silently upscales (the backend
// `resize_to_width` returns None rather than enlarge — core/images.py, downscale-
// only). So when a chosen source falls below the recommended minimum, the honest
// move is to SAY SO — the image may render soft at full size — and to NEVER imply
// the system will enlarge or auto-sharpen it. Guidance is advisory, not a gate:
// a small source is a valid upload; the author chooses.

// The §9 composition caps the guidance derives from. Stated as named constants so
// the ×2 derivation reads at the call site, not as bare literals.
const IMAGE_BLOCK_CAP = 1080; // the image-rich full-width content cap (§9)
const GENERAL_CONTENT_CAP = 900; // the largest *resized* rendition / full-width-text serve (§9)
const SECTION_FLOAT_CAP = 600; // the desktop float's max drawn width (§9)
const RETINA_FACTOR = 2; // a crisp render wants a ×2 source (retina / lightbox)

/** The upload's use-context — a render-time UI hint, NEVER a persisted model field
 *  (RTS-2: no contract change). Threaded from the calling surface (BLOCKS-04/05);
 *  the general media route passes none → "general". */
export type UploadContext = "image-block" | "section-float" | "general";

/** The recommended MINIMUM source width (px) for a context. The single source of
 *  truth for AC-2 — three contexts yield three distinct, §9-traceable numbers.
 *  `image-block` → 2160 (×2 of 1080); `section-float` → 1200 (×2 of 600);
 *  `general`/undefined → 1800 (×2 of the 900 content serve). Three distinct,
 *  §9-traceable numbers. */
export function recommendedMinWidth(context?: UploadContext): number {
  switch (context) {
    case "image-block":
      return IMAGE_BLOCK_CAP * RETINA_FACTOR; // 2160
    case "section-float":
      return SECTION_FLOAT_CAP * RETINA_FACTOR; // 1200
    case "general":
    default:
      // No use-context: advise a reasonable floor — ×2 of the 900 content serve.
      // Distinct from both 2160 (the demanding full-width case) and 1200 (the
      // small float), so the three contexts stay three different recommendations.
      return GENERAL_CONTENT_CAP * RETINA_FACTOR; // 1800
  }
}

/** The visible-voice guidance copy (AC-1/AC-2/AC-5): states the recommended minimum
 *  AND names the WHY (a crisp full-width image is drawn at ×2 of the 1080 cap) in
 *  plain language — help, not jargon, not a scold. */
export function recommendedSizeHint(context?: UploadContext): string {
  const min = recommendedMinWidth(context);
  switch (context) {
    case "image-block":
      // Names the why: drawn full-width at the 1080 cap, ×2 for a crisp retina render.
      return `For a crisp full-width image, upload at least ~${min}px wide — it's drawn ×2 of the 1080px page width so screens stay sharp.`;
    case "section-float":
      return `A floated image is drawn small, so ~${min}px wide is plenty for a crisp result.`;
    case "general":
    default:
      return `Upload at least ~${min}px wide for a crisp image at common sizes — drawn ×2 of the 900px content width.`;
  }
}

/** True when a chosen source's width falls below the context's recommended minimum.
 *  The predicate behind the honest "may render soft" copy (AC-3). A non-positive or
 *  unknown width (0/undefined) is treated as "not below" — we only warn when we
 *  actually know the source is too small, never on a missing measurement. */
export function isBelowRecommended(
  sourceWidth: number | undefined,
  context?: UploadContext,
): boolean {
  if (!sourceWidth || sourceWidth <= 0) return false;
  return sourceWidth < recommendedMinWidth(context);
}

/** The honest below-minimum copy (AC-3, PQ-5): tells the author the image MAY render
 *  soft at full size — help, not a scold — and NEVER promises an enlarge / auto-fix
 *  (no fabricated crispness). The system refuses to fake the pixels; this tells the
 *  truth instead. */
export function softRenderNotice(context?: UploadContext): string {
  const min = recommendedMinWidth(context);
  return `This image is smaller than ~${min}px, so it may render soft at full size. It'll still be used as-is — we never enlarge it (that would only fake sharpness).`;
}
