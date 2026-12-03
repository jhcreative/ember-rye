// The house lightbox — the ONE overlay a public page opens over itself (BACKLOG-0393 extracted it
// from the image gallery's zoom, where it was born: GALLERY-01, MOTION-01, 2026-07-27/30).
//
// A native <dialog> on the top layer, black stage, the round ✕ at the top right. What it owns is
// the part every lightbox must get right and that is easy to get subtly wrong:
//
//   • OPEN: lock the page behind it (no background scroll) and `showModal()` — the dialog's own
//     focus trap, Escape and top layer, for free (the hand-rolled-over-hacked path).
//   • CLOSE, by every route — ✕, Escape, a click on the backdrop — runs the SAME exit animation.
//     `close()` drops the dialog out of the top layer in the same frame, so it is DEFERRED:
//     `data-closing` drives the exit keyframes (app.scss, `.tlr-gallery-zoom[data-closing]`) and
//     the real `close()` follows on the dialog's own `animationend`, with a timer backstop so a
//     browser that never fires it (or a stylesheet with no animation) cannot strand it open.
//     Reduced motion closes at once: making someone who asked for less motion wait out a delay
//     would be the same disrespect in a different currency (PQ-6).
//   • AFTER CLOSE: unlock the page, run the owner's hook, return focus to whatever opened it (a11y).
//
// What it does NOT own is the content: the photo zoom (gallery-enhance.ts) puts an image,
// traversal and pinch inside it; the film lightbox (video-lightbox.ts) puts a player. Each owner
// passes its markup and a hook, and keeps its own listeners on what it put there.
//
// The markup an owner passes is its own static template (no author data); author text is set
// afterwards through `textContent`, never through this string.

const prefersReducedMotion = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/** How long the exit may take before the backstop closes for real. > `--tlr-motion-reveal`. */
const CLOSE_BACKSTOP_MS = 600;

export interface Lightbox {
  readonly dialog: HTMLDialogElement;
  /** Show it modally over a locked page; focus returns to `opener` when it closes. */
  open(opener: HTMLElement): void;
  /** Close by the animated route every user-facing exit takes. */
  close(): void;
  /** Remove it and every listener; never leaves the page locked. */
  destroy(): void;
}

export function createLightbox(opts: {
  /** Class(es) on the dialog. `tlr-gallery-zoom` is the house skin and is always present. */
  className?: string;
  /** The owner's static inner markup, placed after the shared ✕. */
  html: string;
  /** Runs after the dialog has closed, before focus returns (stop a film, reset a pinch). */
  onClosed?: () => void;
}): Lightbox {
  const d = document.createElement("dialog");
  d.className = ["tlr-gallery-zoom", opts.className].filter(Boolean).join(" ");
  // Close stays an ✕ (a close glyph, not a directional pointer).
  d.innerHTML = `<button type="button" class="tlr-gallery-zoom-close" aria-label="Close">×</button>${opts.html}`;
  document.body.appendChild(d);

  let returnFocusTo: HTMLElement | null = null;
  let closeTimer = 0;

  const finishClose = () => {
    if (!d.hasAttribute("data-closing")) return;
    window.clearTimeout(closeTimer);
    d.removeAttribute("data-closing");
    d.close();
  };
  const requestClose = () => {
    if (!d.open) return;
    if (prefersReducedMotion()) {
      d.close();
      return;
    }
    if (d.hasAttribute("data-closing")) return; // already on the way out
    d.setAttribute("data-closing", "");
    closeTimer = window.setTimeout(finishClose, CLOSE_BACKSTOP_MS);
  };
  // Only the dialog's OWN animation ends the close — the content and the controls animate too, and
  // any of their animationend events would otherwise cut the exit short.
  const onAnimEnd = (e: AnimationEvent) => {
    if (e.target === d) finishClose();
  };
  // Escape fires `cancel` and then closes natively. Preventing the default lets the same exit
  // animation run, so every route out of the lightbox looks the same.
  const onCancel = (e: Event) => {
    e.preventDefault();
    requestClose();
  };
  // A click on the backdrop (the dialog element itself, outside its content) closes.
  const onBackdrop = (e: MouseEvent) => {
    if (e.target === d) requestClose();
  };
  const onClosed = () => {
    document.documentElement.style.overflow = "";
    opts.onClosed?.();
    returnFocusTo?.focus();
  };
  const closeBtn = d.querySelector<HTMLButtonElement>(".tlr-gallery-zoom-close")!;

  closeBtn.addEventListener("click", requestClose);
  d.addEventListener("animationend", onAnimEnd);
  d.addEventListener("cancel", onCancel);
  d.addEventListener("click", onBackdrop);
  d.addEventListener("close", onClosed);

  return {
    dialog: d,
    open(opener) {
      returnFocusTo = opener;
      // Lock the page behind the full-screen lightbox so it can't scroll (the modal covers the
      // viewport top to bottom; this stops the background scroll gesture).
      document.documentElement.style.overflow = "hidden";
      if (!d.open) d.showModal();
    },
    close: requestClose,
    destroy() {
      window.clearTimeout(closeTimer);
      closeBtn.removeEventListener("click", requestClose);
      d.removeEventListener("animationend", onAnimEnd);
      d.removeEventListener("cancel", onCancel);
      d.removeEventListener("click", onBackdrop);
      d.removeEventListener("close", onClosed);
      document.documentElement.style.overflow = ""; // safety: never leave it locked
      d.remove();
    },
  };
}
