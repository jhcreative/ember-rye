// The ONE Pointer glyph (ADR-0019) — a single non-equilateral triangle pointing RIGHT,
// centroid at (8,8) so every rotation turns about the centre. This is the SHARED SOURCE OF
// TRUTH for the mark: the React <Pointer> primitive imports POINTER_PATH from here, and the
// vanilla-DOM gallery enhancer (progressive enhancement on the PUBLIC page — it can't import
// a React component) builds its buttons with pointerSvgMarkup(). One path, one vocabulary,
// no inlined-SVG copy drifting out of sync (the lightbox used to carry its own duplicate).

export type PointerDirection = "up" | "down" | "left" | "right";

// Base shape points RIGHT (nose 9 wide, base 7.74 tall — non-equilateral so the facing is
// unambiguous). Kept byte-identical to the value the SVG path attribute expects.
export const POINTER_PATH = "M5 4.13 L5 11.87 L14 8 Z";

// Degrees to rotate the right-pointing base to face each direction. Matches the React
// Pointer.module.scss rotations exactly (right 0 / down 90 / left 180 / up -90≡270).
const ROTATION: Record<PointerDirection, number> = { right: 0, down: 90, left: 180, up: 270 };

// Vanilla-DOM markup string for the Pointer, rotated to `direction`. DECORATIVE
// (aria-hidden) — the host <button> owns the accessible name (ADR-0019). Rotation is inline
// so a call site needs no per-direction CSS rule (the lightbox's old `.tlr-gallery-arrow`
// rotate-180 hack is gone). `currentColor` so it inherits the button's ink.
export function pointerSvgMarkup(direction: PointerDirection, className = "tlr-gallery-arrow"): string {
  return `<svg class="${className}" viewBox="0 0 16 16" aria-hidden="true" focusable="false" style="transform:rotate(${ROTATION[direction]}deg)"><path d="${POINTER_PATH}" fill="currentColor"/></svg>`;
}
