// Disclosure enhancer (BLOCKS-09) — the branded, brand-timed open/close for the native
// <details> disclosure. PROGRESSIVE ENHANCEMENT ONLY: the element works fully without
// this (collapsed-in-DOM, keyboard + screen-reader native, opens on click — see
// disclosure-render.ts). This lazily upgrades the instant native toggle to a smooth
// height + opacity animation on the motion token, the same "one control drives the
// reveal" posture as the hero settle (hero-settle). Mirrors the gallery enhancer:
// lazy-imported by PageView only when a disclosure is on the page (BP-3 — disclosure-less
// pages pay nothing), re-run per client navigation, torn down via the returned cleanup.

// Match the SCSS motion tokens — kept in sync by hand (a JS animation can't read an SCSS
// variable; the token is the source of truth). SNAPPY like the SidePanel: $tlr-motion-base
// (200ms) + $tlr-motion-ease — a quick unfurl that settles, not a slow deliberate reveal
// (John, 2026-07-03). The slide is small so the motion reads as brisk.
const DURATION_MS = 200;
const EASE = "cubic-bezier(0.2, 0, 0, 1)";
// The content slides in from a touch above as it unfurls (and back up on close) — the
// "comes down / rolls up" character, echoing the SidePanel's transform-driven entrance.
const SLIDE = "6px";

/**
 * Upgrade every `details[data-tlr-disclosure]` under `root` to an animated open/close.
 * Returns a cleanup that removes the listeners and cancels any in-flight animation.
 *
 * Under `prefers-reduced-motion: reduce` we do NOT intercept — the native instant toggle
 * stands, and CSS snaps the pointer (BP-5 / PQ-6). The animation intercepts the summary
 * click so it can (a) reveal the content before opening and (b) hold the content in the
 * DOM through the CLOSE tween before finally setting `open = false`.
 */
export function enhanceDisclosures(root: ParentNode = document): () => void {
  const reduce =
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const cleanups: Array<() => void> = [];

  root.querySelectorAll<HTMLDetailsElement>("details[data-tlr-disclosure]").forEach(
    (details) => {
      const summary = details.querySelector<HTMLElement>("summary");
      const body = details.querySelector<HTMLElement>(".tlr-disclosure-body");
      if (reduce || !summary || !body) return;

      let anim: Animation | null = null;
      const onClick = (e: MouseEvent) => {
        e.preventDefault(); // we own the toggle for the duration of the tween
        anim?.cancel();
        const closing = details.open;
        body.style.overflow = "hidden";
        let from: number;
        let to: number;
        if (closing) {
          from = body.offsetHeight;
          to = 0;
        } else {
          // Open: reveal AND clamp to 0 in the SAME synchronous step, BEFORE the browser
          // paints — otherwise it paints one frame at full height (the "snap") and the tween
          // never visibly plays. scrollHeight is the full content height even while clamped.
          details.open = true;
          body.style.height = "0px";
          from = 0;
          to = body.scrollHeight;
        }
        anim = body.animate(
          {
            height: [`${from}px`, `${to}px`],
            opacity: closing ? [1, 0] : [0, 1],
            transform: closing
              ? ["translateY(0)", `translateY(-${SLIDE})`]
              : [`translateY(-${SLIDE})`, "translateY(0)"],
          },
          { duration: DURATION_MS, easing: EASE },
        );
        anim.onfinish = () => {
          body.style.overflow = "";
          body.style.height = "";
          if (closing) details.open = false; // collapse only AFTER the close tween
          anim = null;
        };
      };

      summary.addEventListener("click", onClick);
      cleanups.push(() => {
        summary.removeEventListener("click", onClick);
        anim?.cancel();
      });
    },
  );

  return () => cleanups.forEach((c) => c());
}
