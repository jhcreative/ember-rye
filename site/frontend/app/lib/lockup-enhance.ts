// BACKLOG-0565 (X9, Jony's sign-off walk, 2026-12-02): the lockup's sub-line fit, on PUBLIC pages.
//
// The fit (site-name-lockup.ts, John 2026-08-01) ran only in SiteNameLockup's React layout
// effect, and a public page does not hydrate React (lib/public-enhance.ts: enhancers in plain
// DOM). So on every public page the sub-line kept its natural tracking: "JAZZ SUPPER CLUB" sat
// short of "Ember & Rye" in the header and the hero alike, each at whatever width its size gave
// it, never the one measured letterspacing the design promises. This is the same fit as a public
// enhancer, the way the hero's settle became one (HERO-01/02/03).
//
// The fit is in `em`, so it is scale-invariant: the header's lockup and the hero's (which the
// settle resizes every frame) take the same tracking, and nothing re-measures per frame. A lockup
// that is not rendered (zero width: the header's, hidden under a hero) is left until it is.

import { countSubChars, fitSubline } from "./site-name-lockup";

/** Fit one `.tlr-lockup`: measure the sub-line at its natural width, then set the tracking. */
export function fitLockup(root: HTMLElement): void {
  const nameEl = root.querySelector<HTMLElement>(".tlr-lockup__name");
  const subEl = root.querySelector<HTMLElement>(".tlr-lockup__sub");
  if (!nameEl || !subEl) return;
  // Clear the previous fit first, or the measure would read its own output and creep.
  root.style.setProperty("--tlr-lockup-track", "0em");
  root.style.setProperty("--tlr-lockup-scale", "1");
  const nameWidth = nameEl.getBoundingClientRect().width;
  if (nameWidth <= 0) return; // not rendered: nothing honest to measure against
  const fit = fitSubline({
    nameWidth,
    subWidth: subEl.getBoundingClientRect().width,
    subFontSize: parseFloat(getComputedStyle(subEl).fontSize),
    subChars: countSubChars(subEl.textContent ?? ""),
  });
  root.style.setProperty("--tlr-lockup-track", `${fit.trackingEm}em`);
  root.style.setProperty("--tlr-lockup-scale", `${fit.sizeScale}`);
}

/** Fit every lockup in the document now, again once the web fonts land, and on resize. */
export function enhanceLockups(root: Document): () => void {
  const fitAll = () =>
    root.querySelectorAll<HTMLElement>(".tlr-lockup").forEach(fitLockup);
  fitAll();
  let live = true;
  void root.fonts?.ready.then(() => {
    if (live) fitAll();
  });
  window.addEventListener("resize", fitAll);
  return () => {
    live = false;
    window.removeEventListener("resize", fitAll);
  };
}
