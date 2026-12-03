// The crop an image grid or a pillar's child cards take (BACKLOG-0499).
//
// ONE vocabulary for both surfaces, and it is the backend's: `GalleryBinding.aspect` and
// `PageRead.card_aspect` share the four words (schemas/galleries.GalleryAspect). Each word
// maps to three statements that must agree, or the image letterboxes inside a box that lies
// about its shape: the `ar=` crop the server performs (routers/media.CROP_ASPECTS), the
// width/height pair stamped on the <img> so the box is reserved before decode (PQ-33), and the
// `aspect-ratio` app.scss gives the box (`[data-aspect="…"]`). The token below is the first and
// the third; `box` is the second.
//
// 4:3 IS THE DEFAULT. The callers emit no `data-aspect` for it. The 4:3 default serves the
// `ar=4x3` crop since 0509; live galleries moved by ruling (John, 2026-11-23). A caller that must
// show the whole photo (the product fold, v1.1.6 B-1) asks renderGallery for `uncropped`.

import type { components } from "./api/types.gen";
import {
  CARD_CROP_ASPECT,
  CROP_ASPECT,
  SQUARE_CROP_ASPECT,
  WIDE_CROP_ASPECT,
} from "./media-url";

export type GridAspect = NonNullable<
  components["schemas"]["GalleryBinding"]["aspect"]
>;

type CropToken =
  | typeof CARD_CROP_ASPECT
  | typeof CROP_ASPECT
  | typeof SQUARE_CROP_ASPECT
  | typeof WIDE_CROP_ASPECT;

// `box` is the 400-wide pair: 400 is the 1x crop width (media-url.CROP_WIDTHS), and every
// ratio lands on an integer there (16:9 is 400x225), so the pair is exact.
const ASPECTS: Record<
  GridAspect,
  { token: CropToken; box: { w: number; h: number } }
> = {
  "4:3": { token: CARD_CROP_ASPECT, box: { w: 400, h: 300 } },
  "4:5": { token: CROP_ASPECT, box: { w: 400, h: 500 } },
  "1:1": { token: SQUARE_CROP_ASPECT, box: { w: 400, h: 400 } },
  "16:9": { token: WIDE_CROP_ASPECT, box: { w: 400, h: 225 } },
};

/** A stored value → one of the four, defaulting to 4:3 (absent, null, or anything unknown). */
export function gridAspectOf(value: string | null | undefined): GridAspect {
  return value && value in ASPECTS ? (value as GridAspect) : "4:3";
}

/** The `ar=` token the server crops to, which is also the `data-aspect` value. */
export function cropTokenOf(aspect: GridAspect): CropToken {
  return ASPECTS[aspect].token;
}

/** The intrinsic pair for the <img>, the same ratio as the crop. */
export function boxOf(aspect: GridAspect): { w: number; h: number } {
  return ASPECTS[aspect].box;
}

/** ` data-aspect="4x5"`, or "" for the default, so a 4:3 surface's markup is unchanged. */
export function aspectAttr(aspect: GridAspect): string {
  return aspect === "4:3" ? "" : ` data-aspect="${cropTokenOf(aspect)}"`;
}
