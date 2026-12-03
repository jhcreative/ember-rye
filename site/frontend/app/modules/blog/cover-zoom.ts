// The feature cover's zoom (BACKLOG-0503): the post's cover opens in the house lightbox, the
// same dialog a gallery's photo opens in (lib/lightbox.ts: the ✕, Escape, the backdrop, the
// open and close motion, the scroll lock and focus return are all its own). This file puts ONE
// photograph inside it, with the cover's caption and credit: no prev/next and no counter.
//
// The markup is the gallery zoom's own skin (`.tlr-gallery-zoom-figure`, `-image`, `-spinner`,
// `-caption`), so the photo is drawn by the same rules: fitted to the screen and never enlarged
// past its own pixels. The caption is one figcaption, a flex column (BACKLOG-0502), so a caption
// that wraps pushes the credit down instead of printing over it.
//
// The template below is static. The caption and credit text arrive through `textContent`; a
// credit link is a CLONE of the page's own anchor, which the server rendered from an href it had
// already checked (blog-post-body `safeCreditHref`), never a string assembled here.
//
// PINCH AND PAN (BACKLOG-0521). On a phone the photo zooms and pans by the gallery's own hands
// (lib/photo-pinch.ts), not a copy of them. The skin sets `touch-action: none` on the image, so
// without them a pinch did nothing at all: the browser's zoom was off and nothing replaced it.
// Only the <img> transforms; the ✕, the caption and the credit stay pinned to the window.
import { createLightbox, type Lightbox } from "../../lib/lightbox";
import { attachPhotoPinch, type PhotoPinch } from "../../lib/photo-pinch";

import { COVER_ZOOM_MARKER } from "./public-enhance";

const TEMPLATE =
  `<figure class="tlr-gallery-zoom-figure">` +
  `<img class="tlr-gallery-zoom-image" alt="" />` +
  `<div class="tlr-gallery-zoom-spinner" aria-hidden="true" hidden></div>` +
  `<figcaption class="tlr-gallery-zoom-caption" hidden>` +
  `<span class="tlr-gallery-zoom-caption-text"></span>` +
  `<span class="tlr-post-cover-zoom-credit"></span>` +
  `</figcaption>` +
  `</figure>`;

export function enhanceCoverZoom(root: Document): () => void {
  const triggers = Array.from(
    root.querySelectorAll<HTMLButtonElement>(COVER_ZOOM_MARKER),
  );
  if (triggers.length === 0) return () => {};

  let box: Lightbox | null = null;
  let img: HTMLImageElement;
  let spinner: HTMLElement;
  let cap: HTMLElement;
  let capText: HTMLElement;
  let credit: HTMLElement;
  let pinch: PhotoPinch;

  // The gallery zoom's loading state: hide the picture and show the spinner until the original
  // has decoded, so a slow file never shows a blank stage as if it had failed.
  const remeasure = () => pinch.remeasure();
  const settled = () => {
    img.removeAttribute("data-loading");
    spinner.hidden = true;
    img.toggleAttribute("data-error", img.naturalWidth === 0);
  };

  function ensure(): Lightbox {
    if (box) return box;
    // A cover closed mid-zoom opens at rest next time: the whole photograph, never the corner a
    // reader left it on.
    box = createLightbox({
      className: "tlr-post-cover-zoom",
      html: TEMPLATE,
      onClosed: () => pinch.reset(),
    });
    const d = box.dialog;
    img = d.querySelector(".tlr-gallery-zoom-image") as HTMLImageElement;
    spinner = d.querySelector(".tlr-gallery-zoom-spinner") as HTMLElement;
    cap = d.querySelector(".tlr-gallery-zoom-caption") as HTMLElement;
    capText = d.querySelector(".tlr-gallery-zoom-caption-text") as HTMLElement;
    credit = d.querySelector(".tlr-post-cover-zoom-credit") as HTMLElement;
    pinch = attachPhotoPinch(img);
    img.addEventListener("load", settled);
    img.addEventListener("error", settled);
    img.addEventListener("load", remeasure);
    return box;
  }

  function open(trigger: HTMLButtonElement) {
    const lb = ensure();
    const figure = trigger.closest(".tlr-post-featured");
    const cover = trigger.querySelector<HTMLImageElement>("img");
    const captionText =
      figure?.querySelector(".tlr-post-featured-text")?.textContent?.trim() ??
      "";
    const creditNode =
      figure?.querySelector(".tlr-post-featured-credit") ?? null;
    const creditLink = creditNode?.querySelector("a") ?? null;

    pinch.reset();
    img.removeAttribute("data-error");
    img.alt = cover?.alt ?? "";
    img.src = trigger.dataset.zoomSrc ?? "";
    if (img.complete) settled();
    else {
      img.setAttribute("data-loading", "");
      spinner.hidden = false;
    }
    capText.textContent = captionText;
    capText.hidden = captionText === "";
    if (creditLink) credit.replaceChildren(creditLink.cloneNode(true));
    else credit.textContent = creditNode?.textContent?.trim() ?? "";
    const hasCredit = (credit.textContent ?? "") !== "";
    credit.hidden = !hasCredit;
    cap.hidden = captionText === "" && !hasCredit;
    cap.dataset.text = cap.hidden ? "none" : "some";
    lb.open(trigger);
  }

  const offs = triggers.map((t) => {
    const onClick = () => open(t);
    t.addEventListener("click", onClick);
    return () => t.removeEventListener("click", onClick);
  });

  return () => {
    for (const off of offs) off();
    if (box) {
      img.removeEventListener("load", settled);
      img.removeEventListener("error", settled);
      img.removeEventListener("load", remeasure);
      pinch.destroy();
      box.destroy();
      box = null;
    }
  };
}
