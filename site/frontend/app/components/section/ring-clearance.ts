// BACKLOG-0348: keep the active element's selection ring off a floated image.
//
// The Section image is a CSS float (§9). A block beside a float keeps its FULL-WIDTH box, and only
// its line boxes get shorter, so the text keeps to its column while the ring
// (`.tlr-sec-line-text[data-active]::after`, drawn `inset: -5px` round that box) runs straight
// across the picture. CSS cannot ask "how much of me is beside the float". `flow-root` would narrow
// the box, but it would also stop a long paragraph wrapping under the image, so the editor would
// no longer compose like the published page. The text layout stays as it is. This measures where
// the text actually is and tells the ring how much to give up on the image's side:
//
//   - beside the image for its whole height: cut the full height, and the ring's edge moves to the
//     middle of the gap between the image and the text;
//   - beside it and then on under it: cut only a notch the image's height, and the ring becomes an L
//     (the CSS closes the notch with a matching edge);
//   - not beside it at all (phone/inline stacks, no image, below it, a list item, the headline): null.
//
// Pure geometry first (`ringClearance`, unit-tested), then the one DOM read that feeds it.

export type Rect = { left: number; top: number; right: number; bottom: number };

export interface RingClearance {
  /** The side the image floats on, and so the side the ring is cut on. */
  side: "left" | "right";
  /** How far in from the ring's edge on that side the cut reaches (whole px). */
  width: number;
  /** How far down from the ring's top the cut reaches (whole px), or null for the full height. */
  height: number | null;
}

export interface ClearanceInput {
  /** The ring's box: the element's box grown by the ring inset. */
  ring: Rect;
  /** The floated image's border box. */
  image: Rect;
  side: "left" | "right";
  /** The image's margin on the text side (the gap the text keeps from it). */
  gap: number;
  /** The top of the element's first line that has gone past the image (runs under it), or null. */
  firstLineUnder: number | null;
}

export function ringClearance({ ring, image, side, gap, firstLineUnder }: ClearanceInput): RingClearance | null {
  const meets =
    ring.left < image.right && image.left < ring.right && ring.top < image.bottom && image.top < ring.bottom;
  if (!meets) return null;
  // The ring's new edge: halfway across the gap, so it clears the image and the text keeps air.
  const edge = side === "left" ? image.right + gap / 2 : image.left - gap / 2;
  const width = Math.round(side === "left" ? edge - ring.left : ring.right - edge);
  if (width <= 0) return null;
  if (firstLineUnder == null) return { side, width, height: null };
  // The notch closes halfway between the image's foot and the first line that runs under it.
  const foot = image.bottom + Math.max(1, (firstLineUnder - image.bottom) / 2);
  const height = Math.round(foot - ring.top);
  if (height <= 0) return null;
  return { side, width, height: height >= ring.bottom - ring.top ? null : height };
}

/**
 * Measure the clearance for an active `.tlr-sec-line-text` inside a Section shell. Only an image
 * that is really floated counts: on the phone and inline bands it stacks (`float: none`), and the
 * full-width ring is then correct.
 */
export function measureRingClearance(el: HTMLElement, shell: HTMLElement, inset: number): RingClearance | null {
  const fig = shell.querySelector<HTMLElement>(".tlr-sec-figure");
  if (!fig) return null;
  const cs = getComputedStyle(fig);
  if (cs.float !== "left" && cs.float !== "right") return null;
  const side = cs.float;
  const image = (fig.querySelector("img") ?? fig).getBoundingClientRect();
  const e = el.getBoundingClientRect();
  const ring = { left: e.left - inset, top: e.top - inset, right: e.right + inset, bottom: e.bottom + inset };
  const gap = parseFloat(side === "left" ? cs.marginRight : cs.marginLeft) || 0;
  // A line has gone under the image once it reaches back across the image's inner edge.
  const range = document.createRange();
  range.selectNodeContents(el);
  let firstLineUnder: number | null = null;
  for (const r of range.getClientRects()) {
    if (r.width === 0) continue;
    const under = side === "left" ? r.left < image.right : r.right > image.left;
    if (under && r.top >= image.top && (firstLineUnder == null || r.top < firstLineUnder)) firstLineUnder = r.top;
  }
  return ringClearance({ ring, image, side, gap, firstLineUnder });
}

/** Write the clearance onto the shell, where the ring's CSS reads it; null clears it. */
export function applyRingClearance(shell: HTMLElement, c: RingClearance | null): void {
  if (!c) {
    shell.removeAttribute("data-ring-side");
    shell.removeAttribute("data-ring-notch");
    shell.style.removeProperty("--tlr-ring-cut-w");
    shell.style.removeProperty("--tlr-ring-cut-h");
    return;
  }
  shell.setAttribute("data-ring-side", c.side);
  shell.style.setProperty("--tlr-ring-cut-w", `${c.width}px`);
  if (c.height == null) {
    shell.removeAttribute("data-ring-notch");
    shell.style.removeProperty("--tlr-ring-cut-h");
  } else {
    shell.setAttribute("data-ring-notch", "");
    shell.style.setProperty("--tlr-ring-cut-h", `${c.height}px`);
  }
}

/**
 * placeControlsTab's read of the active element's box. A prose line (`.tlr-sec-line-text`) is
 * ringed by `::after { inset: -5px }`, so its box is the ring, `ringInset` outside it. A cta editor
 * has no ring, and its own border IS the box. For a ringed line this also writes the float
 * clearance onto the shell, and returns the cut on the left, so the controls tab moves with the
 * ring's top-left corner: beside the picture, not on it.
 */
export function placeRing(el: HTMLElement, shell: HTMLElement, ringInset: number): { inset: number; cut: number } {
  const ringed = el.classList.contains("tlr-sec-line-text");
  const c = ringed ? measureRingClearance(el, shell, ringInset) : null;
  applyRingClearance(shell, c);
  return { inset: ringed ? ringInset : 0, cut: c?.side === "left" ? c.width : 0 };
}

/**
 * Re-place the ring whenever the geometry it was measured against moves without a render (cold
 * review, finding 1): the figure resizing (400 → 600 runs a 160 ms width transition, measured at its
 * start), a lazy image decoding after the paragraph was ringed (no width/height attributes, so the
 * float has no height until then), the active element's own size (the padding breathe), the end
 * of any figure transition, and the window. All of it coalesces through one animation frame, so a
 * transition's stream of resize callbacks costs one measure per frame. Returns the unsubscribe.
 */
export function observeRing(shell: HTMLElement | null, onChange: () => void): () => void {
  if (!shell || typeof ResizeObserver === "undefined") return () => {};
  let frame = 0;
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(() => ((frame = 0), onChange()));
  };
  const ro = new ResizeObserver(schedule);
  const fig = shell.querySelector<HTMLElement>(".tlr-sec-figure");
  for (const el of [fig, fig?.querySelector("img"), shell.querySelector(".tlr-sec-line-text[data-active]")])
    if (el) ro.observe(el);
  fig?.addEventListener("transitionend", schedule);
  window.addEventListener("resize", schedule);
  return () => {
    ro.disconnect();
    fig?.removeEventListener("transitionend", schedule);
    window.removeEventListener("resize", schedule);
    cancelAnimationFrame(frame);
  };
}
