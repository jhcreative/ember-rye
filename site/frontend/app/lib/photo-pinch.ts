// Pinch and pan for ONE photograph in the house lightbox (BACKLOG-0521). Moved here whole from
// gallery-enhance.ts (John, 2026-09-02), so the gallery's zoom and the post cover's zoom
// (cover-zoom.ts) drive the same hands instead of the cover having none.
//
// WHY THE IMAGE ALONE TRANSFORMS. Native `touch-action: pinch-zoom` was tried first and reverted:
// it zooms the WHOLE PAGE, so the ✕, the caption and the counter grow and slide along with the
// photo, because native page zoom has no idea of "just this element". The only way to zoom just
// the image is to stop the browser doing it (`touch-action: none` on `.tlr-gallery-zoom-image` and
// `-figure`, app.scss) and drive a `transform` on the <img> from here. Every control is a sibling
// of the transformed element, so it stays put by construction, not by effort.
//
// NEEDS A REAL TOUCHSCREEN TO VERIFY. A desktop simulator or trackpad has no multi-touch input,
// so `pointers.size` never reaches 2 there and the pinch branch never runs (John, 2026-09-02: "no
// change in simulator" on the first attempt; that was the code never being exercised, not
// failing). Chromium's CDP touch input does reach two pointers, which is what the e2e drives; a
// phone is still the check that closes a change here.
//
// The scale starts at 1, not below: `object-fit: contain` already fits the whole photo at rest, so
// zoom only goes UP, and the pan is held inside the photo's rest box, not the viewport.

export const MAX_SCALE = 4;
/** A pinch released at or below this snaps back to rest, so the photo is never left stranded
 *  slightly zoomed with no visible way back. */
export const REST_SNAP = 1.02;

export interface PhotoPinch {
  /** Back to rest (scale 1, no pan, no pointers): a new photo, an open, a close. */
  reset(): void;
  /** Re-reads the photo's rest box. Call once the image has loaded and laid out. */
  remeasure(): void;
  /** Removes every listener this attached and clears the transform. */
  destroy(): void;
}

/** The part of an <img> the helper touches; a real HTMLImageElement satisfies it. Narrow so the
 *  state machine can be driven in node by a test without a DOM. */
export interface PinchTarget {
  style: { transform: string };
  getBoundingClientRect(): { width: number; height: number };
  setPointerCapture?(pointerId: number): void;
  addEventListener(type: string, fn: (e: PointerEvent) => void): void;
  removeEventListener(type: string, fn: (e: PointerEvent) => void): void;
}

type Point = { x: number; y: number };

export function attachPhotoPinch(img: PinchTarget): PhotoPinch {
  let scale = 1;
  let baseW = 0;
  let baseH = 0;
  let panX = 0;
  let panY = 0;
  const pointers = new Map<number, Point>();
  let pinchStartDist = 0;
  let pinchStartScale = 1;
  let panStart: { x: number; y: number; panX: number; panY: number } | null = null;

  function clampPan(x: number, y: number, s: number): Point {
    const overflowX = Math.max(0, (baseW * s - baseW) / 2);
    const overflowY = Math.max(0, (baseH * s - baseH) / 2);
    return {
      x: Math.min(overflowX, Math.max(-overflowX, x)),
      y: Math.min(overflowY, Math.max(-overflowY, y)),
    };
  }
  function apply() {
    img.style.transform = `translate(${panX}px, ${panY}px) scale(${scale})`;
  }
  function remeasure() {
    const prev = img.style.transform;
    img.style.transform = "none"; // the rect below must be the PRE-transform box
    const r = img.getBoundingClientRect();
    baseW = r.width;
    baseH = r.height;
    img.style.transform = prev;
  }
  function reset() {
    pointers.clear();
    pinchStartDist = 0;
    panStart = null;
    scale = 1;
    panX = 0;
    panY = 0;
    img.style.transform = "";
  }
  function distance(): number {
    const [a, b] = Array.from(pointers.values());
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  function onDown(e: PointerEvent) {
    img.setPointerCapture?.(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    // The rest box can be zero if the image loaded before this was attached, or the window
    // turned since: measure at the first touch of a gesture, when it is certainly laid out.
    if (pointers.size === 1 && scale === 1) remeasure();
    if (pointers.size === 2) {
      pinchStartDist = distance();
      pinchStartScale = scale;
      panStart = null; // a pinch in progress overrides a lone-finger pan
    } else if (pointers.size === 1 && scale > 1) {
      panStart = { x: e.clientX, y: e.clientY, panX, panY };
    }
  }
  function onMove(e: PointerEvent) {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2 && pinchStartDist > 0) {
      scale = Math.min(MAX_SCALE, Math.max(1, pinchStartScale * (distance() / pinchStartDist)));
      const p = clampPan(panX, panY, scale);
      panX = p.x;
      panY = p.y;
      apply();
    } else if (pointers.size === 1 && panStart) {
      const p = clampPan(panStart.panX + (e.clientX - panStart.x), panStart.panY + (e.clientY - panStart.y), scale);
      panX = p.x;
      panY = p.y;
      apply();
    }
  }
  function onUp(e: PointerEvent) {
    pointers.delete(e.pointerId);
    pinchStartDist = 0;
    if (scale <= REST_SNAP) {
      scale = 1;
      panX = 0;
      panY = 0;
      apply();
    }
    const [rest] = Array.from(pointers.values());
    panStart = pointers.size === 1 && scale > 1 ? { x: rest.x, y: rest.y, panX, panY } : null;
  }

  img.addEventListener("pointerdown", onDown);
  img.addEventListener("pointermove", onMove);
  img.addEventListener("pointerup", onUp);
  img.addEventListener("pointercancel", onUp);

  return {
    reset,
    remeasure,
    destroy() {
      img.removeEventListener("pointerdown", onDown);
      img.removeEventListener("pointermove", onMove);
      img.removeEventListener("pointerup", onUp);
      img.removeEventListener("pointercancel", onUp);
      reset();
    },
  };
}
