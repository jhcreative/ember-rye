// The film lightbox (BACKLOG-0393). A press on a video-gallery frame opens that film enlarged in
// the house lightbox (lightbox.ts — the image zoom's own dialog, ✕, motion, scroll lock and focus
// return), playing. John, 2026-10-06: "has lightbox effect to enlarge".
//
// WHY THIS IS SYNCHRONOUS AND STATICALLY IMPORTED (ADR-0035's lesson, ADR-0112 §7): `autoplay=1`
// only starts if the iframe is created inside the user's click gesture. `public-enhance.ts` binds
// the one delegated click listener before any await and calls `openVideoLightbox` directly, so the
// dialog opens and the player is built in the same task as the click. DOM only, a few hundred
// bytes; nothing here imports anything that could delay it.
//
// ONE AT A TIME (AC-5 as ruled): there is one film dialog per page and it is modal, so nothing
// behind it can be pressed while it is open; opening it puts exactly one iframe on its stage.
// CLOSING STOPS THE FILM: every exit (✕, Escape, the backdrop) ends in the shell's `close`, where
// the iframe is removed — the soundtrack goes with it — and focus returns to the slide's button.
//
// SECURITY: the iframe comes from `buildYoutubeIframe` (video-facade-enhance.ts), the same builder
// the single player uses: the nocookie origin pinned in CSP frame-src, the id re-checked, ADR-0035's
// sandbox and `allow` set. The title and caption are read from the button's escaped data-
// attributes and written back with `textContent`, never `innerHTML`.

import { createLightbox, type Lightbox } from "./lightbox";
import { buildYoutubeIframe } from "./video-facade-enhance";

let box: Lightbox | null = null;
let stage: HTMLElement;
let caption: HTMLElement;

function ensureBox(): Lightbox {
  if (box && box.dialog.isConnected) return box;
  box = createLightbox({
    className: "tlr-video-lightbox",
    html:
      `<figure class="tlr-video-lightbox-figure">` +
      `<div class="tlr-video-lightbox-stage"></div>` +
      `<figcaption class="tlr-video-lightbox-caption"></figcaption>` +
      `</figure>`,
    // Closing stops the film: the player leaves the page with the dialog.
    onClosed: () => stage.replaceChildren(),
  });
  stage = box.dialog.querySelector<HTMLElement>(".tlr-video-lightbox-stage")!;
  caption = box.dialog.querySelector<HTMLElement>(".tlr-video-lightbox-caption")!;
  // The figure fills the dialog to centre the stage, so a click in the black around the film lands
  // on the FIGURE, not on the dialog the shell listens to. That black is this lightbox's backdrop.
  const figure = box.dialog.querySelector<HTMLElement>(".tlr-video-lightbox-figure")!;
  const lb = box;
  figure.addEventListener("click", (e) => {
    if (e.target === figure) lb.close();
  });
  return box;
}

/** Open the film behind this gallery play button, enlarged and playing. Call from the click. */
export function openVideoLightbox(btn: HTMLElement): void {
  const title = btn.dataset.videoTitle ?? "";
  const iframe = buildYoutubeIframe(btn.dataset.youtubeId ?? "", title);
  if (!iframe) return; // an id that fails the shape gate opens nothing

  const lb = ensureBox();
  const aspect = btn.closest<HTMLElement>(".tlr-video-gallery")?.dataset.aspect === "9:16" ? "9:16" : "16:9";
  lb.dialog.dataset.aspect = aspect;
  // The dialog is named by the film, so a screen reader announces what opened.
  lb.dialog.setAttribute("aria-label", title || "Video");

  caption.replaceChildren();
  if (title) {
    const t = document.createElement("span");
    t.className = "tlr-video-lightbox-title";
    t.textContent = title;
    caption.append(t);
  }
  const note = btn.dataset.videoCaption ?? "";
  if (note) caption.append(document.createTextNode(note));

  // The film's own poster under the player (Jony, screens 2026-10-06): YouTube paints black while
  // it loads, and a black stage in a black lightbox read as nothing having happened. The frame the
  // reader just pressed holds the stage until the player covers it. It reuses the slide's own
  // image (already fetched, same URL), so it costs no new request; a 9:16 with no cover has none
  // and its stage is black, the colour of that slide.
  const shown = btn.querySelector<HTMLImageElement>(".tlr-video-poster")?.currentSrc ?? "";
  const under: HTMLElement[] = [];
  if (shown) {
    const img = document.createElement("img");
    img.className = "tlr-video-poster";
    img.src = shown;
    img.alt = "";
    under.push(img);
  }
  stage.replaceChildren(...under, iframe); // exactly one player, ever
  // FOCUS STAYS ON THE ✕, where `showModal()` puts it — NOT in the player, as the single player
  // does (ADR-0112 §7). Measured (BACKLOG-0393, Chromium): with focus inside the cross-origin
  // YouTube frame, Escape is the frame's key and never reaches this dialog, so the one exit a
  // keyboard user expects stopped working. From the ✕, Escape closes and Tab reaches the player.
  // The film still autoplays: the iframe was built inside the click gesture.
  lb.open(btn);
}

/** Remove the film lightbox and its listeners (page teardown on client navigation). */
export function destroyVideoLightbox(): void {
  box?.destroy();
  box = null;
}
