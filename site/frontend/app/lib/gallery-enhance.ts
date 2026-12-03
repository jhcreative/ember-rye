// Client-side gallery enhancer (GALLERY-01 / ADR-0021 addendum + Jony's map).
//
// PROGRESSIVE ENHANCEMENT: the gallery markup is fully server-rendered and
// crawlable on its own (real-text captions, alt, JSON-LD). This module HYDRATES
// that markup with interaction — it never re-renders it — and is loaded lazily
// (dynamic import from PageView) only on pages that actually have a gallery, so it
// adds zero weight elsewhere (BP-3 / PQ-3). No framework, no library: ~one screen
// of hand-rolled DOM; the zoom is the house lightbox (lightbox.ts: a native <dialog>, free
// focus-trap + Esc + top layer — the hand-rolled-over-hacked path).
//
//   • data-layout="slide" → prev/next controls + arrow-key scroll over the
//     CSS scroll-snap track (the smooth scrolling is already CSS).
//   • data-layout="grid"  → each thumbnail opens a full-screen <dialog> zoom with
//     prev/next, a caption, an optional link, Esc/backdrop close, focus return.
//
// enhanceGalleries(root) returns a cleanup that removes everything it injected, so
// PageView can re-run it per client navigation without leaking nodes or listeners.
//
// The prev/next controls render the SHARED Pointer glyph (pointerSvgMarkup) — the same mark
// the React <NavButton>/<Pointer> use (ADR-0019), so the slide nav and the lightbox speak
// one vocabulary with the rest of the app, not a hand-rolled ‹›/inlined-SVG copy.

import { pointerSvgMarkup } from "./pointer-svg";
import { zoomTriggerLabel } from "./gallery-zoom-label";
import { createLightbox, type Lightbox } from "./lightbox";
import { attachPhotoPinch, type PhotoPinch } from "./photo-pinch";

interface ZoomItem {
  src: string;
  alt: string;
  caption: string;
  href: string | null;
}

const prefersReducedMotion = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

function readItems(section: Element): ZoomItem[] {
  return Array.from(section.querySelectorAll<HTMLElement>(".tlr-gallery-item")).map((li) => {
    const img = li.querySelector<HTMLImageElement>(".tlr-gallery-image");
    const link = li.querySelector<HTMLAnchorElement>(".tlr-gallery-link");
    const cap = li.querySelector<HTMLElement>(".tlr-gallery-caption");
    return {
      // Prefer the full original (data-zoom-src) for the zoom — the thumbnail
      // src/srcset is a downscaled variant; the lightbox shows full size (AC-5).
      src: img?.dataset.zoomSrc || img?.currentSrc || img?.src || "",
      alt: img?.alt ?? "",
      caption: cap?.textContent ?? "",
      href: link?.getAttribute("href") ?? null,
    };
  });
}

export function enhanceGalleries(root: ParentNode = document): () => void {
  const sections = Array.from(root.querySelectorAll<HTMLElement>(".tlr-gallery"));
  if (sections.length === 0) return () => {};

  const cleanups: Array<() => void> = [];

  // One shared zoom lightbox for all grid galleries on the page (built on first need).
  let lightbox: Lightbox | null = null;
  let zoomItems: ZoomItem[] = [];
  let zoomIndex = 0;
  let zoomImg: HTMLImageElement;
  let zoomSpinner: HTMLElement;
  let zoomCap: HTMLElement;
  let zoomCapText: HTMLElement;
  let zoomLink: HTMLAnchorElement;
  let zoomCounter: HTMLElement;
  let zoomFigure: HTMLElement;

  // Loading state (John, 2026-09-02 — "I get same image for a flash and then new image
  // loads in"). Setting `.src` on an existing <img> does NOT clear what it currently
  // shows — the browser keeps painting the OLD photo until the new one finishes
  // downloading and decoding, so a slow network read as a stale picture flashing before
  // the real one popped in. `data-loading` fades the image out and reveals the spinner
  // immediately at the swap; `onZoomImgSettled` (the image's own `load`/`error`) fades it
  // back in once there is something real to show — cheap, since <img> (unlike a CSS
  // background-image) fires real load events to hook into.
  function onZoomImgSettled() {
    zoomImg.removeAttribute("data-loading");
    zoomSpinner.hidden = true;
    zoomImg.toggleAttribute("data-error", zoomImg.naturalWidth === 0);
  }
  function paintZoom() {
    const it = zoomItems[zoomIndex];
    if (!it) return;
    zoomImg.removeAttribute("data-error");
    zoomImg.src = it.src;
    // Already decoded (cached, or the browser was faster than this line) — no loading
    // state at all, so a fast/repeat view never sees a spinner it didn't need.
    if (zoomImg.complete) {
      onZoomImgSettled();
    } else {
      zoomImg.setAttribute("data-loading", "");
      zoomSpinner.hidden = false;
    }
    zoomImg.alt = it.alt;
    // BACKLOG-0502: the caption's text and its link share one figcaption (a flex column), so a
    // caption that wraps pushes the link down instead of printing under it. The figcaption shows
    // when either is present; `data-text` says whether it carries words, which is what the scrim
    // follows (a link alone keeps its old, scrim-less place at the bottom).
    zoomCapText.textContent = it.caption;
    if (it.href) {
      zoomLink.href = it.href;
      zoomLink.hidden = false;
    } else {
      zoomLink.hidden = true;
    }
    zoomCap.hidden = it.caption === "" && !it.href;
    zoomCap.dataset.text = it.caption === "" ? "none" : "some";
    zoomCounter.textContent = `${zoomIndex + 1} / ${zoomItems.length}`;
    resetPinch(); // a new photo always opens at rest, never mid-zoom from the last one
  }

  // ── Pinch/pan zoom (John, 2026-09-02): the IMAGE ONLY ─────────────────────────────────
  // The hands live in photo-pinch.ts (BACKLOG-0521), shared with the post cover's zoom, so the
  // two lightboxes can't drift apart. It transforms `zoomImg` alone; why, and why a phone is
  // the check that closes a change to it, is written there.
  let pinch: PhotoPinch | null = null;
  const resetPinch = () => pinch?.reset();
  const measureBase = () => pinch?.remeasure();

  // ── Directional traversal (John, 2026-07-30) ────────────────────────────────────────
  // Moving to the NEXT image is a forward move — the current one leaves LEFT, its successor
  // arrives from the RIGHT; previous mirrors it. The same sentence a forward page navigation
  // speaks (MOTION-01), running the same `tlr-slide-*` keyframes (app.scss).
  //
  // Sequenced here rather than in CSS because the SWAP has to happen between the two phases:
  // exit → paint → enter. CSS can animate an element; it cannot know when to change what the
  // element is showing.
  //
  // The fallback timer is not defensive padding. `animationend` does not fire if the figure
  // is display:none, if the animation is interrupted, or if a browser drops the event — and
  // the failure mode without it is the WORST one available: the lightbox stranded on an
  // exited (invisible, translated) frame with no way back. The timer guarantees the phase
  // always completes, so the reader always ends up looking at a photograph (PQ-5).
  const PHASE_MS = 320; // > $tlr-motion-base (200ms); only reached when animationend is lost

  /** Run one phase on the figure, then continue. Resolves through EITHER animationend or the
   *  guard timer, whichever comes first, and never both. Returns a canceller. */
  function runPhase(phase: "exit" | "enter", dir: "forward" | "back", done: () => void) {
    const fig = zoomFigure;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      fig.removeEventListener("animationend", onEnd);
      clearTimeout(timer);
      done();
    };
    // Accept ONLY this phase's own animation. `animationend` bubbles, and the lightbox has
    // other animations in flight around it (the dialog's open/close, and anything a caption
    // or image might grow later) — an unrelated one ending would cut the phase short and the
    // swap would happen mid-slide. Filter on the name, and on the figure being the target.
    const onEnd = (e: AnimationEvent) => {
      if (e.target !== fig || !e.animationName.startsWith("tlr-slide-")) return;
      finish();
    };
    fig.addEventListener("animationend", onEnd);
    const timer = setTimeout(finish, PHASE_MS);
    fig.dataset.dir = dir;
    fig.dataset.phase = phase;
    // Restart the animation when the phase repeats (next → next → next): re-setting the same
    // attribute value does not retrigger it, so force a reflow between removal and set.
    void fig.offsetWidth;
    return () => {
      settled = true;
      fig.removeEventListener("animationend", onEnd);
      clearTimeout(timer);
    };
  }

  function clearPhase() {
    delete zoomFigure.dataset.phase;
    delete zoomFigure.dataset.dir;
  }

  /** Cancels an in-flight traversal and puts the figure back in its resting state. */
  let cancelStep: (() => void) | null = null;

  function step(delta: number) {
    if (zoomItems.length === 0) return;
    // A press during a traversal ABANDONS it rather than queuing: someone holding the arrow
    // key wants to move, not to watch a backlog of slides play out. The abandoned phase is
    // cleared first so the figure can never be left mid-animation.
    cancelStep?.();
    cancelStep = null;
    clearPhase();

    zoomIndex = (zoomIndex + delta + zoomItems.length) % zoomItems.length;

    // No animation to run: a single-image gallery has nothing to traverse, and a reader who
    // asked for reduced motion gets the straight swap (BP-5).
    if (!zoomFigure || zoomItems.length < 2 || prefersReducedMotion()) {
      paintZoom();
      return;
    }

    const dir = delta > 0 ? "forward" : "back";
    cancelStep = runPhase("exit", dir, () => {
      paintZoom(); // the swap, at the hinge between the two phases
      cancelStep = runPhase("enter", dir, () => {
        clearPhase();
        cancelStep = null;
      });
    });
  }
  function ensureDialog(): Lightbox {
    if (lightbox) return lightbox;
    // The house lightbox (lightbox.ts) owns the dialog, the ✕, the open/close motion, Escape,
    // the backdrop, the scroll lock and focus return; this module puts the PHOTO inside it.
    // Prev/next render the SHARED Pointer glyph (pointerSvgMarkup) — left = previous, right =
    // next — each rotated in the markup, so no per-button CSS rotation.
    const box = createLightbox({
      html: `
      <button type="button" class="tlr-gallery-zoom-prev" aria-label="Previous image">${pointerSvgMarkup("left")}</button>
      <figure class="tlr-gallery-zoom-figure">
        <img class="tlr-gallery-zoom-image" alt="" />
        <div class="tlr-gallery-zoom-spinner" aria-hidden="true" hidden></div>
        <figcaption class="tlr-gallery-zoom-caption">
          <span class="tlr-gallery-zoom-caption-text"></span>
          <a class="tlr-gallery-zoom-link" hidden>View →</a>
        </figcaption>
      </figure>
      <button type="button" class="tlr-gallery-zoom-next" aria-label="Next image">${pointerSvgMarkup("right")}</button>
      <p class="tlr-gallery-zoom-counter" aria-live="polite"></p>`,
      // The next open (any photo) starts un-zoomed, never mid-pinch from last time.
      onClosed: resetPinch,
    });
    const d = box.dialog;
    zoomImg = d.querySelector(".tlr-gallery-zoom-image") as HTMLImageElement;
    zoomSpinner = d.querySelector(".tlr-gallery-zoom-spinner") as HTMLElement;
    zoomCap = d.querySelector(".tlr-gallery-zoom-caption") as HTMLElement;
    zoomCapText = d.querySelector(".tlr-gallery-zoom-caption-text") as HTMLElement;
    zoomLink = d.querySelector(".tlr-gallery-zoom-link") as HTMLAnchorElement;
    zoomCounter = d.querySelector(".tlr-gallery-zoom-counter") as HTMLElement;
    // The <figure> is what SLIDES on traversal, and its contents travel with it: the image,
    // its caption and its link. That is the correct grouping — they are all facts about THIS
    // photograph, and a caption that stayed put while its image left would momentarily label
    // the wrong picture. (They are absolutely positioned, but a transform on the figure makes
    // it their containing block, so they move regardless — worth knowing before anyone tries
    // to pin one of them.) What does NOT move is the chrome outside the figure: the counter,
    // close, and the prev/next controls, which belong to the lightbox rather than the image.
    zoomFigure = d.querySelector(".tlr-gallery-zoom-figure") as HTMLElement;

    zoomImg.addEventListener("load", measureBase);
    zoomImg.addEventListener("load", onZoomImgSettled);
    zoomImg.addEventListener("error", onZoomImgSettled);
    pinch = attachPhotoPinch(zoomImg);

    const onPrev = () => step(-1);
    const onNext = () => step(1);
    d.querySelector(".tlr-gallery-zoom-prev")!.addEventListener("click", onPrev);
    d.querySelector(".tlr-gallery-zoom-next")!.addEventListener("click", onNext);
    // Arrow keys within the modal; Esc is the shell's (native to <dialog>).
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft") step(-1);
      else if (e.key === "ArrowRight") step(1);
    };
    d.addEventListener("keydown", onKey);

    cleanups.push(() => {
      zoomImg.removeEventListener("load", measureBase);
      zoomImg.removeEventListener("load", onZoomImgSettled);
      zoomImg.removeEventListener("error", onZoomImgSettled);
      pinch?.destroy();
      pinch = null;
      d.removeEventListener("keydown", onKey);
      box.destroy();
    });
    lightbox = box;
    return box;
  }
  function openZoom(items: ZoomItem[], index: number, opener: HTMLElement) {
    zoomItems = items;
    zoomIndex = index;
    const box = ensureDialog();
    paintZoom();
    box.open(opener);
  }

  for (const section of sections) {
    const grid = section.querySelector<HTMLElement>(".tlr-gallery-grid");
    if (!grid) continue;
    const layout = section.dataset.layout === "grid" ? "grid" : "slide";
    const lightbox = section.dataset.lightbox === "on";

    if (layout === "slide") {
      // The PREV/NEXT CONTROLS ARE NOT HERE ANY MORE (John, 2026-07-30). The gallery used to
      // inject its own right-aligned pair; it now rides the one slider rail, whose arrows are
      // SERVER-RENDERED by gallery-render (sliderRail) and wired generically by
      // `slider-enhance` — the same arrows, edge-visibility rules and fades every feed slider
      // has. Two consequences worth stating:
      //
      //   1. One button pattern, not two. There is no `.tlr-gallery-nav` any more.
      //   2. Injecting them here was the D-15 pattern: React re-syncs the innerHTML container
      //      and wipes nodes an enhancer added. Rendered markup survives that; injected markup
      //      does not.
      //
      // What stays here is what is genuinely the GALLERY's: keyboard scrolling and the list
      // semantics the rail knows nothing about.
      const scrollByItem = (dir: number) => {
        const first = grid.querySelector<HTMLElement>(".tlr-gallery-item");
        const amount = first ? first.offsetWidth + 16 : grid.clientWidth * 0.8;
        grid.scrollBy({ left: dir * amount, behavior: prefersReducedMotion() ? "auto" : "smooth" });
      };

      grid.tabIndex = 0;
      // role="list", NOT "group": the grid is a <ul>, and "group" strips its implicit list
      // role → the <li> items lose listitem semantics (axe 1.3.1 Serious — GALLERY-01 D-2).
      // Explicit "list" also survives Safari/VoiceOver dropping list semantics under
      // list-style:none. The list stays focusable + arrow-scrollable + labelled. (2026-06-27)
      grid.setAttribute("role", "list");
      grid.setAttribute("aria-label", section.getAttribute("aria-label") ?? "Photo gallery");
      const onKey = (e: KeyboardEvent) => {
        if (e.key === "ArrowLeft") { e.preventDefault(); scrollByItem(-1); }
        else if (e.key === "ArrowRight") { e.preventDefault(); scrollByItem(1); }
      };
      grid.addEventListener("keydown", onKey);

      cleanups.push(() => {
        grid.removeEventListener("keydown", onKey);
        grid.removeAttribute("tabindex");
        grid.removeAttribute("role");
      });
    }

    if (lightbox) {
      // Lightbox zoom — applies to EITHER mode (toggle independent of layout). Each
      // image opens a full-screen <dialog>; prev/next traverse the whole gallery
      // from this snapshot.
      const items = readItems(section);
      const figures = Array.from(section.querySelectorAll<HTMLElement>(".tlr-gallery-item"));
      figures.forEach((li, idx) => {
        // Trigger is the IMAGE BLOCK — never the whole <li>, so the keyword links beneath
        // stay plain navigation. An unlinked item's trigger is the <button> gallery-render
        // already emitted with its name (BACKLOG-0318); only the click is wired here. A
        // linked item's <a> is promoted to a button-like control, which ARIA allows.
        const link = li.querySelector<HTMLElement>(".tlr-gallery-link");
        const trigger = link ?? li.querySelector<HTMLElement>(".tlr-gallery-zoom-trigger");
        if (!trigger) return;
        const open = (e: Event) => {
          e.preventDefault(); // a link thumbnail still opens the zoom (its href shows inside)
          openZoom(items, idx, trigger);
        };
        trigger.addEventListener("click", open);
        if (!link) {
          cleanups.push(() => trigger.removeEventListener("click", open));
          return;
        }
        link.setAttribute("role", "button");
        link.tabIndex = 0;
        link.setAttribute("aria-haspopup", "dialog");
        link.setAttribute(
          "aria-label",
          zoomTriggerLabel(items[idx]?.caption ?? "", items[idx]?.alt ?? "", idx + 1, figures.length),
        );
        const onKey = (e: KeyboardEvent) => {
          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openZoom(items, idx, link); }
        };
        link.addEventListener("keydown", onKey);
        cleanups.push(() => {
          link.removeEventListener("click", open);
          link.removeEventListener("keydown", onKey);
          link.removeAttribute("role");
          link.removeAttribute("tabindex");
          link.removeAttribute("aria-haspopup");
        });
      });
    }
  }

  return () => {
    for (const fn of cleanups) fn();
  };
}
