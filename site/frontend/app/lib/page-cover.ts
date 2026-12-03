// ALBUM-04 — the page cover (card thumbnail) rules, as pure functions.
//
// Why this file exists at all: `vitest.config.ts` runs `environment: "node"` and collects
// `app/**/*.test.ts` — there is no jsdom and no testing-library in the template, so logic
// left inside the route component is testable ONLY through a Docker instance e2e. The
// arithmetic and the state rules therefore live here (the shape of
// `lib/section/image-block.ts`), and the component keeps JSX + event wiring.
// See docs/testing/2026-07-26-ALBUM-04-test-contract.md §2.
//
// The URL is NOT rebuilt here — `croppedSrc` already owns the one correct way to ask for a
// 4:3 crop, including the "omit the focal when it is null" rule and the non-finite guard
// (PQ-4). This module only fixes the WIDTH so a call site cannot pass one outside the
// allowlist, where the backend silently returns an uncropped 200.

import { CARD_CROP_ASPECT, croppedSrc, CROP_WIDTHS } from "./media-url";

/** The 1x card rendition — the same width the public card requests (pillar-slot.ts). */
export const COVER_PREVIEW_WIDTH = CROP_WIDTHS[0];

/** One arrow-key step, as a fraction of the frame (AC-A4.04). */
export const FOCAL_STEP = 0.01;

/** Focal precision — 3 decimals, matching the hero's D-08 picker so the two agree. */
const FOCAL_DP = 3;

/** No focal set = auto-centre. The value a nudge starts from when nothing is set yet. */
export const FOCAL_CENTRE = 0.5;

/** The cover fields as the master form holds them (`thumbnail_media_id` is "" for none). */
export interface CoverValues {
  thumbnail_media_id: string;
  thumbnail_focal_x: number | null;
  thumbnail_focal_y: number | null;
}

/** The same three fields as the API takes them (`null` for none). */
export interface CoverPatch {
  thumbnail_media_id: string | null;
  thumbnail_focal_x: number | null;
  thumbnail_focal_y: number | null;
}

export interface Focal {
  x: number;
  y: number;
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
const round = (n: number) => Number(clamp01(n).toFixed(FOCAL_DP));

/**
 * The cover preview URL — the 4:3 crop at the 1x card width.
 *
 * The preview must request exactly what the card will request, or the author frames
 * against a crop that never ships.
 */
export function coverPreviewUrl(
  mediaId: string,
  focalX?: number | null,
  focalY?: number | null,
): string {
  return croppedSrc(mediaId, COVER_PREVIEW_WIDTH, focalX, focalY, CARD_CROP_ASPECT);
}

/**
 * A click inside the preview frame → the focal fraction.
 *
 * Clamped because a pointer can leave the frame mid-drag and a browser will still report
 * the coordinate; a focal outside 0..1 is not a framing choice, it is a bug the backend
 * would have to defend against.
 */
export function focalFromPoint(
  rect: { left: number; top: number; width: number; height: number },
  clientX: number,
  clientY: number,
): Focal {
  // A zero-sized rect (a frame measured before layout) would divide to Infinity/NaN.
  // Centre is the honest answer there — it is what "no choice expressed" means.
  if (!(rect.width > 0) || !(rect.height > 0)) {
    return { x: FOCAL_CENTRE, y: FOCAL_CENTRE };
  }
  return {
    x: round((clientX - rect.left) / rect.width),
    y: round((clientY - rect.top) / rect.height),
  };
}

/**
 * Arrow-key nudge (AC-A4.04) — the keyboard's path to a focal point.
 *
 * `Enter` on a click-position handler has no coordinates to give, so without this the
 * control is mouse-only: WCAG 2.1 AA fails and PQ-10's inverse (pointer served, keyboard
 * not) ships looking fine. An unset focal starts from centre rather than NaN — the
 * nudge-before-any-click path.
 */
export function nudgeFocal(
  focalX: number | null,
  focalY: number | null,
  dx: number,
  dy: number,
): Focal {
  return {
    x: round((focalX ?? FOCAL_CENTRE) + dx * FOCAL_STEP),
    y: round((focalY ?? FOCAL_CENTRE) + dy * FOCAL_STEP),
  };
}

/**
 * Remove the cover — all three fields, in one gesture (AC-A4.05).
 *
 * A focal left behind on a coverless page is a lie in the row: invisible in the browser,
 * and it re-frames the NEXT image the author picks with the previous one's composition.
 * Clearing is therefore one function, not three call sites that must remember each other.
 */
export function clearCover(): CoverValues {
  return {
    thumbnail_media_id: "",
    thumbnail_focal_x: null,
    thumbnail_focal_y: null,
  };
}

/**
 * The save-boundary projection (PQ-21) — only complete state reaches the backend.
 *
 * With no cover, both focals are dropped to null regardless of what the form holds, so a
 * stale focal can never be persisted against an absent image. "" → null keeps the honest
 * null the rest of the payload uses for "not set".
 */
export function coverPatch(values: CoverValues): CoverPatch {
  const mediaId = values.thumbnail_media_id || null;
  if (!mediaId) {
    return { thumbnail_media_id: null, thumbnail_focal_x: null, thumbnail_focal_y: null };
  }
  return {
    thumbnail_media_id: mediaId,
    thumbnail_focal_x: values.thumbnail_focal_x,
    thumbnail_focal_y: values.thumbnail_focal_y,
  };
}
