// BACKLOG-0511 — the footer's background photograph, as the rule root.tsx prints in its per-request
// <style> (the one that carries the brand palette and the wordmark on every route).
//
// ONLY CUSTOM PROPERTIES. The design lives in app.scss (`.tlr-site-footer`), where every image
// declaration reads one of the properties below with today's value as its fallback, and the
// image layer goes invalid and computes to `none` when `--tlr-footer-image` is unset. So a site
// with no footer image gets "" from here and paints its footer byte for byte as before (PP-8).
//
// A RENDITION, SIZED FOR THE FOOTER. The footer spans the window, so it takes the uncropped
// width ladder at the compose breakpoints: 600 for a phone, 900 for a tablet, 1600 above. Never
// the stored original, which keeps its camera metadata (MINOR-5, BACKLOG-0514).
//
// THE SCRIM GUARANTEES AA, it does not hope for it. Over a photograph the footer text turns
// white, under the image quote's scrim (`--tlr-quote-overlay`, which white text always reads on).
// The quote uses 60%; the footer uses the smallest strength at or above that which leaves white
// text at 4.5:1 even over a pure white pixel, so no photograph can make a line unreadable. For a
// dark primary that is the quote's 60% or close to it.
//
// DEFENCE IN DEPTH. The backend accepts only a uuid that names a library image (422 otherwise);
// this re-checks the shape before the id reaches a CSS url(), so anything else is dropped, not
// escaped (`reference_media_id_css_url_sink`).

import { contrastRatio } from "./contrast";
import { COMPOSE_PHONE, COMPOSE_TABLET } from "./breakpoints";
import { responsiveSrc } from "./media-url";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_RE = /^#[0-9a-f]{6}$/i;

/** The image quote's scrim strength (app.scss `.tlr-quote[data-bg="image"]`), the floor. */
export const FOOTER_SCRIM_FLOOR = 60;
/** The floor the footer's white text must clear over the lightest possible pixel. A hair over
 *  4.5:1, so an encoder's rounding on a white photograph cannot tip a line under. */
export const FOOTER_TEXT_TARGET = 4.6;

/** `overlay` at `pct`% over a white pixel, as the browser composites it (sRGB, straight alpha). */
function overWhite(overlay: string, pct: number): string {
  const a = pct / 100;
  const ch = (i: number) =>
    Math.round(a * parseInt(overlay.slice(i, i + 2), 16) + (1 - a) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${ch(1)}${ch(3)}${ch(5)}`;
}

/** The scrim strength, in whole percent, that keeps white footer text at AA over any photograph. */
export function footerScrimPercent(overlay: string): number {
  if (!HEX_RE.test(overlay)) return 100;
  for (let pct = FOOTER_SCRIM_FLOOR; pct < 100; pct++) {
    if (contrastRatio("#ffffff", overWhite(overlay, pct)) >= FOOTER_TEXT_TARGET)
      return pct;
  }
  return 100;
}

/** The media id when it is one, else null: the only value that may reach the url(). */
export function footerImageId(id: string | null | undefined): string | null {
  return id && UUID_RE.test(id) ? id.toLowerCase() : null;
}

/** The rule for root.tsx's inline <style>, or "" when the site has no footer image. */
export function footerImageStyle(
  id: string | null | undefined,
  overlay: string,
): string {
  const mediaId = footerImageId(id);
  if (!mediaId) return "";
  const at = (w: 600 | 900 | 1600) =>
    `--tlr-footer-image:url("${responsiveSrc(mediaId, w)}")`;
  return (
    `.tlr-site-footer{${at(600)};--tlr-footer-scrim:${footerScrimPercent(overlay)}%;` +
    `--tlr-footer-text:#fff;--tlr-footer-ground:var(--tlr-quote-overlay);` +
    `--tlr-footer-fit:cover;--tlr-footer-focus:center;--tlr-footer-fine-print-opacity:1}` +
    `@media (min-width:${COMPOSE_PHONE}px){.tlr-site-footer{${at(900)}}}` +
    `@media (min-width:${COMPOSE_TABLET + 1}px){.tlr-site-footer{${at(1600)}}}`
  );
}
