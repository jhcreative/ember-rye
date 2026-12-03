// Smooth in-page travel for Table-of-Contents links (John, 2026-07-30) — "nav should animate
// scroll down and up rather than blink".
//
// THE APPROACH, and why it is not the obvious one. The obvious fix is `html { scroll-behavior:
// smooth }`. That is global: it also smooths React Router's scroll restoration on every route
// change and the hero settle's programmatic scroll holds (hero-settle), turning unrelated
// instant repositioning into visible travel. So instead the property is switched on for the
// DURATION OF A TOC CLICK and switched off again.
//
// The click is NOT intercepted. No `preventDefault`, no `scrollIntoView`, no `pushState` — the
// browser performs its own anchor navigation exactly as before, which is what keeps the hash in
// the URL, the history entry real (Back returns), and focus moved to the target for assistive
// tech. All this changes is HOW the browser gets there. Reimplementing anchor navigation in JS
// to add an animation would mean reimplementing three behaviours that already work.

/** The scrolling element the anchor jump moves. Documented as a constant because the property
 *  must be set on the SCROLL CONTAINER, and for a document-level anchor that is <html>. */
const scroller = () => document.documentElement;

/** How long to leave smooth scrolling on. Long enough for a full-page travel to finish, short
 *  enough that an unrelated programmatic scroll a moment later is unaffected. There is no
 *  event that reliably reports "the smooth scroll ended" everywhere (`scrollend` is not
 *  universal), so this is a window, not a guess at a duration. */
const SMOOTH_WINDOW_MS = 1200;

const prefersReducedMotion = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/**
 * Wire smooth scrolling for TOC anchors. Returns a cleanup.
 *
 * DELEGATED at the document, deliberately: the TOC lives inside the React
 * `dangerouslySetInnerHTML` container, whose nodes React replaces on re-sync — a listener bound
 * to the links themselves would be dropped (the D-15 lesson, and the same reason the video
 * facade delegates). One listener on a node React never replaces cannot go stale.
 */
export function enhanceTocScroll(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;

  const onClick = (e: MouseEvent) => {
    // Leave modified clicks alone — cmd/ctrl/shift-click is "open elsewhere", not "travel".
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
      return;
    }
    const link = (e.target as Element | null)?.closest?.(
      ".tlr-toc-list a[href^='#']",
    ) as HTMLAnchorElement | null;
    if (!link) return;
    // A reader who asked for less motion gets the instant jump — the honest reduced-motion
    // answer is no travel, not slower travel (BP-5 / PQ-6).
    if (prefersReducedMotion()) return;

    const el = scroller();
    el.style.scrollBehavior = "smooth";
    clearTimeout(timer);
    timer = setTimeout(() => {
      el.style.removeProperty("scroll-behavior");
    }, SMOOTH_WINDOW_MS);
  };

  document.addEventListener("click", onClick);
  return () => {
    document.removeEventListener("click", onClick);
    clearTimeout(timer);
    // Never leave the document in smooth mode on unmount — the next route's scroll
    // restoration would inherit it.
    scroller().style.removeProperty("scroll-behavior");
  };
}
