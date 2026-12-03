// Client-side slider enhancer — WIRES the server-rendered `.tlr-slider` primitive (the one
// horizontal-scroller nav shared by every feed slider, reviews included; John, 2026-07-16).
//
// The arrows already exist in the HTML (lib/slider.ts sliderShell), born `is-hidden`. This
// module attaches behaviour to them per the established rules:
//   • nothing to scroll (every card fits)  → NEITHER arrow
//   • at the very start                     → no LEFT arrow
//   • at the very end                       → no RIGHT arrow
//   • otherwise                             → BOTH arrows
//
// WHY A MUTATIONOBSERVER (the D-15 saga): the slider lives inside a React
// `dangerouslySetInnerHTML` container. React RE-SYNCS that container after mount — replacing
// the slider nodes with fresh copies, which drops our listeners AND resets the arrows to their
// born `is-hidden` state. A one-shot enhancer therefore reveals the arrows and then loses them
// on the next re-sync (intermittently — "arrows gone again"). So we WIRE idempotently (a
// `data-slider-wired` guard) and OBSERVE the container: every re-sync re-wires the fresh nodes
// and re-runs `update()`, so the arrows survive. Nothing here injects DOM (that got wiped too).

const prefersReducedMotion = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

const EPS = 2; // sub-pixel tolerance — fractional scrollLeft/widths would flicker an exact test

export function enhanceSliders(root: ParentNode = document): () => void {
  const scope: ParentNode = root;

  // Wire every not-yet-wired slider, and refresh arrow visibility on all of them. Idempotent:
  // a slider whose track already carries `data-slider-wired` just gets its `update()` re-run
  // (its listeners are still attached — same element). A slider whose nodes React just replaced
  // is fresh (no guard flag) → full wire.
  const wire = () => {
    for (const slider of Array.from(scope.querySelectorAll<HTMLElement>(".tlr-slider"))) {
      const track = slider.querySelector<HTMLElement>(".tlr-slider-track");
      const prev = slider.querySelector<HTMLButtonElement>(".tlr-slider-arrow--prev");
      const next = slider.querySelector<HTMLButtonElement>(".tlr-slider-arrow--next");
      if (!track || !prev || !next) continue;

      const update = () => {
        const max = track.scrollWidth - track.clientWidth;
        const overflow = max > EPS; // every card fits → nothing to scroll → no arrows
        prev.classList.toggle("is-hidden", !overflow || track.scrollLeft <= EPS);
        next.classList.toggle("is-hidden", !overflow || track.scrollLeft >= max - EPS);
        // Same "every card fits" fact the arrows already use, reused rather than a second
        // measurement: a track with room to spare reads as a stranded row of cards hugging
        // the start edge, so it centers under its heading instead. Only ever added when
        // there is genuinely no overflow — a scrollable track keeps justify-content's
        // default `start`, because centering a SCROLLABLE grid pushes its zero scroll
        // position into the (now off-screen) leading space in some browsers.
        track.classList.toggle("tlr-slider-track--fits", !overflow);
      };

      if (track.dataset.sliderWired) {
        update(); // already wired (same element) — just refresh visibility
        continue;
      }
      track.dataset.sliderWired = "1";

      const scrollByCard = (dir: number) => {
        const card = track.firstElementChild as HTMLElement | null; // one card = the scroll step
        const amount = card ? card.offsetWidth + 16 : track.clientWidth * 0.8; // 16 ≈ $tlr-space-4
        track.scrollBy({
          left: dir * amount,
          behavior: prefersReducedMotion() ? "auto" : "smooth",
        });
      };
      prev.addEventListener("click", () => scrollByCard(-1));
      next.addEventListener("click", () => scrollByCard(1));
      track.addEventListener("scroll", update, { passive: true });
      if (typeof ResizeObserver !== "undefined") {
        new ResizeObserver(update).observe(track); // GC'd with the element on re-sync
      }
      update(); // initial state (at start → left hidden, right shown if it overflows)
    }
  };

  wire();

  // Re-wire whenever React re-syncs the innerHTML container (structural mutations only —
  // childList; our own class toggles are attribute changes and don't retrigger this).
  let mo: MutationObserver | undefined;
  if (typeof MutationObserver !== "undefined") {
    const container = document.querySelector("[data-page]") ?? document.body;
    mo = new MutationObserver(() => wire());
    mo.observe(container, { childList: true, subtree: true });
  }

  return () => {
    mo?.disconnect();
  };
}
