// THE CTA CONTEXT FRAME (ADR-0085) — what you say before the click.
//
// One renderer for two blocks. The signup block and the CTA Stay do the same job — put a
// control on the page and give a reader a reason to use it — and until now only one of them
// had anywhere to put the reason. A CTA Stay was a bare button; a signup had a heading and a
// line above its own button. John, 2026-08-12: *"they should both have configurable context
// around the CTA click."*
//
// WHY IT TAKES A CLASS PREFIX rather than emitting one shared set of classes: a host is free
// to keep its own type styling (a prefix a caller controls, not one this module bakes in).
// Signup and the CTA Stay panel both pass "tlr-cta" now (BACKLOG-0099, 2026-08-13) — John
// asked for exact visual parity between them, not merely the same shape — so they render
// through literally the same `.tlr-cta-title` / `.tlr-cta-body` rules. The prefix stays
// generic rather than hardcoded to "tlr-cta" for whichever THIRD host needs its own voice
// next; two callers agreeing today doesn't mean a future one must.

import { escapeHtml } from "./html-escape";
import { mediaSrc } from "./media-url";
import { MQ_MOBILE } from "./breakpoints";

/** The image half of a frame, as the block schema stores it (`CtaContextImage`). */
export interface CtaFrameImage {
  media_id: string;
  alt: string;
  placement?: "float-left" | "float-right" | null;
}

// The rendition widths a framed image can need.
//
// "A couple of hundred CSS px" (the original comment here) stopped being true when the
// mobile rule went from a flat 12rem to `width: 100%` of the card (app.scss, "Was a flat
// 12rem; the ratio is what 'consistently' asked for") — measured on a real phone at 460px
// rendered width, John, 2026-08-15. 300 covers roughly half that at 1×; every mobile
// render was fetching a candidate meant for something under half its actual size. 900
// covers a 460px box at ~2×, with room for the box being wider still on a large phone —
// and it is already in `ALLOWED_VARIANT_WIDTHS`, so this is a size the platform already
// blessed for exactly this kind of need, not a new one. 600 stays as the middle rung
// (desktop 1×/2× at the frame's typical height-driven size). No new cache fan-out beyond
// one more already-allowed width; GALLERY-02's bound is unchanged.
//
// NO `ar=` PARAMETER. A crop aspect outside `CROP_ASPECTS` ({4x5, 3x2}) silently returns an
// UNCROPPED original — the fail-toward-the-largest-file shape BACKLOG-0070 and 0082 both exist
// to close. A frame image keeps its own aspect and is bounded by the height cap instead.
const FRAME_WIDTHS = [300, 600, 900] as const;

// `sizes` has to tell the browser how wide the box ACTUALLY renders, or srcset selection
// picks the wrong candidate regardless of how many widths are offered (John, 2026-08-15 —
// this was the other half of the mobile blur: a flat "300px" sizes hint on a box rendering
// at 460px, so the browser under-fetched even when a large-enough candidate existed).
// $tlr-breakpoint-mobile (640px, _breakpoints.scss `tlr-mobile`) is the exact width class
// the CSS itself switches on to `width: 100%`; below it the box IS the viewport width
// (minus the page gutter, which 100vw over-reports slightly — acceptable, it only pushes
// srcset selection toward a larger candidate, never a blurrier one). Above it, the frame's
// height-driven desktop size varies with the adjacent copy's height and cannot be known
// statically; 400px is the same "typical" figure the platform's OTHER float widths default
// to (DEFAULT_FLOAT_WIDTH, schemas/blocks.py), not a new number.
const FRAME_SIZES = `${MQ_MOBILE} 100vw, 400px`;

/** The frame's three pieces, built separately so a caller can compose its own layout. */
export interface CtaFrameParts {
  img: string;
  heading: string;
  body: string;
}

/**
 * The frame's three pieces, or `null` when there is nothing to frame.
 *
 * `prefix` names the host's existing classes (`tlr-signup` → `.tlr-signup-title`).
 */
export function ctaFrameParts(
  title: string,
  description: string,
  image: CtaFrameImage | null,
  prefix: string,
): CtaFrameParts | null {
  const t = title.trim();
  const d = description.trim();
  const hasImage = !!image && image.media_id.trim() !== "" && image.alt.trim() !== "";
  // Honest-empty: nothing to say and nothing to show renders nothing at all, rather than an
  // empty box that takes vertical space away from the control (PQ-5).
  if (t === "" && d === "" && !hasImage) return null;

  let img = "";
  if (hasImage) {
    const id = image!.media_id.trim();
    // `float-left` is the default the schema declares; an unrecognised value falls to it
    // rather than emitting an unknown modifier class that would paint nothing (BACKLOG-0081's
    // lesson — a class with no rules behind it looks fine and does nothing).
    const side = image!.placement === "float-right" ? "right" : "left";
    const srcset = FRAME_WIDTHS.map((w) => `${mediaSrc(id)}?w=${w} ${w}w`).join(", ");
    // `src` (the no-srcset fallback) uses the MIDDLE width, not the smallest — a browser or
    // crawler that ignores srcset entirely should get something reasonable at the frame's
    // typical desktop size, not the smallest candidate that exists only to serve tiny
    // viewports (the same reasoning FRAME_WIDTHS[0] getting this job never actually applied).
    img =
      `<img class="tlr-cta-frame-img tlr-cta-frame-img--${side}" ` +
      `src="${escapeHtml(`${mediaSrc(id)}?w=${FRAME_WIDTHS[1]}`)}" ` +
      `srcset="${escapeHtml(srcset)}" sizes="${FRAME_SIZES}" ` +
      // Alt is REQUIRED by the schema, so this is content alt and never decorative.
      `alt="${escapeHtml(image!.alt)}" loading="lazy" decoding="async">`;
  }

  const heading = t !== "" ? `<h2 class="${prefix}-title">${escapeHtml(t)}</h2>` : "";
  const copy = d !== "" ? `<p class="${prefix}-body">${escapeHtml(d)}</p>` : "";
  return { img, heading, body: copy };
}

/**
 * The frame's markup, or `""` when there is nothing to frame. The signup block's shape:
 * one float-wrap div, image first in source order since it floats (the same order a
 * Section figure takes, for the same reason).
 */
export function ctaFrame(
  title: string,
  description: string,
  image: CtaFrameImage | null,
  prefix: string,
): string {
  const parts = ctaFrameParts(title, description, image, prefix);
  if (!parts) return "";
  return `<div class="tlr-cta-frame">${parts.img}${parts.heading}${parts.body}</div>`;
}
