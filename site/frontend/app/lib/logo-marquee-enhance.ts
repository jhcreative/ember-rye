// Logo-marquee behaviour — the small amount that CSS genuinely cannot do (John, 2026-09-10).
//
// The SCROLL ITSELF IS PURE CSS: `.tlr-logo-marquee-track` runs a `translate` keyframe
// forever (app.scss). Nothing here schedules a frame, measures a position, or moves the
// strip on a timer. This module adds exactly three behaviours the stylesheet has no way to
// express, and nothing else:
//
//   1. CLICK / SPACE / ENTER ANYWHERE ON THE STRIP TOGGLES PAUSE. CSS can pause on `:hover`
//      but has no notion of "toggled by a click", and `:hover` is the wrong trigger anyway —
//      it makes the strip stop whenever the pointer merely crosses it.
//   2. A SWIPE TAKES PRECEDENCE. While a finger is down the animation pauses and the strip
//      follows the finger; on release it resumes from wherever the drag left it, unless the
//      reader has paused it.
//   3. `aria-pressed` tracks the paused state so the control is honest to a screen reader.
//   4. THE DEFERRED LOGOS ARE PROMOTED once the page has loaded and the strip is within
//      reach. This is not an optimisation — it is the only thing that makes the strip
//      complete. See the block above `promoteDeferred` for the measurement.
//
// WHY THE DRAG DOES NOT FIGHT THE ANIMATION. The keyframes animate the `translate` property;
// this writes `--tlr-marquee-shift`, which feeds a separate `transform: translateX(...)`.
// Two independent properties composing at used-value time (app.scss says the same thing from
// the CSS side), so the drag never has to read, cancel or re-base the running animation.
//
// PROGRESSIVE ENHANCEMENT: with no JS the strip still scrolls, because the animation is CSS.
// What a no-JS reader loses is the ability to pause it — which is why `prefers-reduced-motion`
// is handled in the stylesheet rather than here. A reader who needs it stopped gets it
// stopped without executing a line of this file.

// ── Why the deferred logos need promoting at all (John, 2026-09-11) ─────────────────
//
// John: "on initial page load, starts fine then after first round of images scroll by we hit
// a long white space where no logos appear at all - after a bit, another round of images pops
// in."
//
// Measured on a 22-logo strip, 44 `<img>` across the two copies, forty seconds after the
// strip was scrolled into view:
//
//     decoded 7/44      per-copy [7/22  0/22]      total network requests: 7
//
// Seven — the ones that happened to sit inside the viewport — and then nothing, ever. Not
// slow: NEVER. The other fifteen in the visible copy and all twenty-two in the clone were
// never requested at all.
//
// THE REASON IS THE ANIMATION ITSELF. `@keyframes tlr-logo-marquee` animates the `translate`
// property, and `translate`/`transform` do not affect LAYOUT position — which is the position
// `loading="lazy"` is evaluated against. The strip is visibly moving and, to the image loader,
// nothing has moved an inch. So a lazy logo that starts outside the viewport is outside it
// forever. The "another round pops in" is not a late load; it is the SAME seven logos coming
// back round when the -50% loop restarts, with the other thirty-seven slots blank.
//
// This is why the promotion cannot be left to the browser, and why `loading="lazy"` alone was
// never going to work on an auto-scrolling strip: laziness needs a scroll that changes layout,
// and a marquee deliberately never has one.
const PAUSED = "data-paused";
const DRAGGING = "data-dragging";
// Mirrors LOGO_DEFERRED_ATTR in gallery-render.ts — the markup and the promotion have to
// agree on one attribute name, and only the first six are meant to be left alone.
const DEFERRED = "data-marquee-deferred";
// Below this, a touch is a tap (toggle), not a drag. 8px is the conventional slop radius —
// a finger never lands perfectly still, and treating 2px of tremor as a swipe would make the
// strip jump on every tap.
const DRAG_SLOP = 8;

// How much runway the strip gets before it is promoted. Two viewport heights: enough that a
// strip below the fold has its logos in hand well before the reader reaches it, and still
// short enough that a strip four screens down a long page costs nothing to a reader who
// never scrolls there (BP-3/PQ-3 — no over-fetch).
const PROMOTE_ROOT_MARGIN = "200% 0px";

/** Run `fn` once the load event has passed — or immediately, if it already has. Promotion
 *  waits for `load` on purpose: these images are decoration for content further down, and
 *  nothing about them should compete with the page's own LCP. */
function afterLoad(fn: () => void): () => void {
  if (document.readyState === "complete") {
    fn();
    return () => {};
  }
  window.addEventListener("load", fn, { once: true });
  return () => window.removeEventListener("load", fn);
}

/** Promote every deferred logo in `el` to an eager fetch.
 *
 *  THE CLONE GOES ONE FRAME LATER, and that is the whole of John's "we have 22 original
 *  images right now, should not have 44 load events". Both copies carry byte-identical
 *  `src`/`srcset`, so the clone's twenty-two resolve out of the cache rather than off the
 *  network — but only if the real copy asked first. Promoting all forty-four in one pass
 *  leaves that to the browser's concurrent-request de-duplication, which is very likely
 *  right and is not a guarantee. One frame of ordering makes it one.
 *
 *  `img.loading = "eager"` on an un-fetched lazy image starts the fetch immediately; there is
 *  no need to touch `src`. The marker attribute is removed so a second pass is a no-op. */
function promoteDeferred(el: HTMLElement): void {
  const uls = Array.from(el.querySelectorAll<HTMLElement>(".tlr-logo-marquee-track > ul"));
  const promote = (scope: ParentNode) => {
    for (const img of Array.from(
      scope.querySelectorAll<HTMLImageElement>(`img[${DEFERRED}]`),
    )) {
      img.removeAttribute(DEFERRED);
      img.removeAttribute("fetchpriority");
      img.loading = "eager";
    }
  };
  const [real, ...clones] = uls;
  if (real) promote(real);
  if (clones.length === 0) return;
  requestAnimationFrame(() => {
    for (const c of clones) promote(c);
  });
}

export function enhanceLogoMarquees(root: ParentNode = document): () => void {
  const teardowns: Array<() => void> = [];

  for (const el of Array.from(root.querySelectorAll<HTMLElement>(".tlr-logo-marquee"))) {
    if (el.dataset.marqueeWired) continue;
    el.dataset.marqueeWired = "1";

    const track = el.querySelector<HTMLElement>(".tlr-logo-marquee-track");
    if (!track) continue;

    // ── promote the deferred logos (see the block above `promoteDeferred`) ───
    //
    // No IntersectionObserver → promote outright. A browser without IO is a browser where
    // "wait until it is nearly in view" cannot be expressed, and a complete strip that cost
    // a few KB early beats a strip with holes in it.
    let stopObserving = () => {};
    const cancelAfterLoad = afterLoad(() => {
      if (typeof IntersectionObserver === "undefined") {
        promoteDeferred(el);
        return;
      }
      const io = new IntersectionObserver(
        (entries) => {
          if (!entries.some((e) => e.isIntersecting)) return;
          io.disconnect();
          promoteDeferred(el);
        },
        { rootMargin: PROMOTE_ROOT_MARGIN },
      );
      io.observe(el);
      stopObserving = () => io.disconnect();
    });

    let shift = 0; // px, the accumulated swipe offset
    let startX = 0;
    let startShift = 0;
    let dragging = false;
    let moved = 0; // max distance travelled this gesture — decides tap vs drag

    const setPaused = (next: boolean) => {
      el.setAttribute(PAUSED, String(next));
      el.setAttribute("aria-pressed", String(next));
    };
    const togglePaused = () => setPaused(el.getAttribute(PAUSED) !== "true");

    const applyShift = () => {
      track.style.setProperty("--tlr-marquee-shift", `${shift}px`);
    };

    // ── tap / keyboard toggle ────────────────────────────────────────────────
    const onClick = () => {
      if (moved > DRAG_SLOP) {
        moved = 0; // that click was the tail of a drag, not a tap — swallow it
        return;
      }
      togglePaused();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      // Space and Enter, because the element is `role="button"` and that is what a button
      // answers to. Space is prevented so the page does not scroll underneath the toggle.
      if (e.key !== " " && e.key !== "Enter") return;
      e.preventDefault();
      togglePaused();
    };

    // ── swipe ────────────────────────────────────────────────────────────────
    const onTouchStart = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!t) return;
      dragging = true;
      moved = 0;
      startX = t.clientX;
      startShift = shift;
      el.setAttribute(DRAGGING, "true"); // pauses the animation for the duration of the gesture
    };
    const onTouchMove = (e: TouchEvent) => {
      if (!dragging) return;
      const t = e.touches[0];
      if (!t) return;
      const dx = t.clientX - startX;
      moved = Math.max(moved, Math.abs(dx));
      // The strip follows the finger 1:1 in whichever direction it went — "move the carousel
      // to what the gesture implies" (John). No inertia and no snap: this is a continuous
      // strip, so there is no item to land on and momentum would only overshoot into a
      // position the animation is about to leave anyway.
      shift = startShift + dx;
      applyShift();
    };
    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      // Resume unless the reader has explicitly paused — the animation carries on from the
      // offset the drag left behind, because the shift is a separate property the keyframes
      // never touch.
      el.removeAttribute(DRAGGING);
    };

    el.addEventListener("click", onClick);
    el.addEventListener("keydown", onKeyDown);
    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: true });
    el.addEventListener("touchend", endDrag, { passive: true });
    el.addEventListener("touchcancel", endDrag, { passive: true });

    teardowns.push(() => {
      cancelAfterLoad();
      stopObserving();
      el.removeEventListener("click", onClick);
      el.removeEventListener("keydown", onKeyDown);
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", endDrag);
      el.removeEventListener("touchcancel", endDrag);
      delete el.dataset.marqueeWired;
    });
  }

  return () => {
    for (const t of teardowns) t();
  };
}
