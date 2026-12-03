// The ONE horizontal-slider primitive shell (server-rendered). Every feed slider — reviews
// and generic feeds alike — wraps its cards in this, so they share one scroller and one set
// of edge nav arrows (the `.tlr-slider-arrow` chrome, ADR-0019 Pointer glyph). John, 2026-07-16:
// "reviews are just a subset of feeds; all feeds show in slider format" — so this is the wrapper
// every slider flavour hooks into.
//
// WHY THE ARROWS ARE RENDERED HERE (not injected by JS): the slider markup lives inside a
// React `dangerouslySetInnerHTML` container (page-view). Nodes injected into that container by
// an enhancer get wiped when React re-syncs the container — which is why the previous
// JS-injected reviews arrows were unreliable (D-15). Rendering the arrows in the HTML makes
// them part of React's managed content, so they persist; `slider-enhance.ts` only WIRES
// behaviour onto them (click + edge-visibility per the established rules) and never injects.
// They are born `is-hidden`, so with no JS there are no dead arrows (progressive enhancement).

import { escapeHtml } from "./html-escape";
import { pointerSvgMarkup } from "./pointer-svg";

export function sliderShell(
  trackClass: string,
  inner: string,
  prevLabel: string,
  nextLabel: string,
): string {
  return sliderRail(
    `<div class="tlr-slider-track ${trackClass}">${inner}</div>`,
    prevLabel,
    nextLabel,
  );
}

/**
 * The same rail, for a caller whose SCROLLER IS ITS OWN ELEMENT (2026-07-30).
 *
 * `sliderShell` above always wraps its cards in a `<div>` track, which is right for a feed —
 * the cards have no list semantics of their own. A photo gallery's scroller is a `<ul>`: the
 * items are `<li>`s and must stay `listitem`s (the axe 1.3.1 finding GALLERY-01 D-2 — a
 * wrapper that strips list semantics is a real accessibility regression, not a markup
 * preference). So the gallery hands its own `<ul class="… tlr-slider-track">` in whole and
 * gets the identical arrows and, through `.tlr-slider`, the identical edge fades.
 *
 * `trackMarkup` MUST carry `tlr-slider-track` — that class is what `slider-enhance` binds to.
 */
export function sliderRail(
  trackMarkup: string,
  prevLabel: string,
  nextLabel: string,
): string {
  return (
    `<div class="tlr-slider">` +
    `<button type="button" class="tlr-slider-arrow tlr-slider-arrow--prev is-hidden" aria-label="${escapeHtml(prevLabel)}">${pointerSvgMarkup("left")}</button>` +
    trackMarkup +
    `<button type="button" class="tlr-slider-arrow tlr-slider-arrow--next is-hidden" aria-label="${escapeHtml(nextLabel)}">${pointerSvgMarkup("right")}</button>` +
    `</div>`
  );
}
