// The navigation-menu mark (John, 2026-07-30) — the Tailor saddle stitch, one row of three.
//
// SINCE ADR-0010 (2026-10-06) THIS IS THE TAILOR MARK AT 24 PX. The stroke table lives in
// TailorMark.tsx; this icon is built from it, so the nav button and the brand mark are one
// drawing and cannot drift. Its rendered markup is held byte-identical to v1.0.4's by
// tailor-mark.test.ts. A change here is a brand change: it goes through ADR-0010.
//
// Replaces the three horizontal bars. A hamburger is a generic control; this is the brand's
// own motif doing the same job — the same stitch that runs the editor's chrome divider and
// the brand mark, turned on its side and repeated three times. It reads as "menu" for the
// same reason the hamburger does (three stacked strokes) while being ours.
//
// ONE FILE FOR EVERY CONTEXT, deliberately. The supplied set had three SVGs: standard (24px,
// #1E2A38), reversed (24px, #F7F4ED) and compact (20px, thinner stroke). They are not three
// icons:
//   • reversed is the same geometry in the light ink — so the stroke is `currentColor` and
//     the mark takes the colour of whatever it sits on. The dark-on-cream header and the
//     white-on-photograph hero are then one file, and neither can drift from the other.
//   • compact is the same geometry SCALED (its coordinates are the 24-box's × 20/24, and its
//     1.76 stroke is 2.112 × 20/24). An SVG scales its stroke with its box, so rendering this
//     viewBox at 20px reproduces the compact spec exactly. A second copy would only be a
//     second thing to keep in sync.
//
// DECORATIVE (aria-hidden), like Pointer: the meaning lives on the host button, which carries
// `aria-label="Menu"`, `aria-haspopup="dialog"` and `aria-expanded`. The glyph is a signifier,
// not the affordance.

import { TAILOR_STITCH, tailorStitchStrokes } from "./TailorMark";

/** The stitch geometry, at the supplied 24-unit box. Exported so a non-React surface
 *  (a vanilla-DOM enhancer, an email template) can emit the same mark rather than redraw it. */
export const NAV_MENU_STROKES = tailorStitchStrokes(3);

/** Stroke weight at the 24-unit box; scales with the rendered size. */
export const NAV_MENU_STROKE_WIDTH = TAILOR_STITCH.stroke;

export function NavMenuIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={NAV_MENU_STROKE_WIDTH}
      strokeLinecap="round"
      aria-hidden="true"
      focusable="false"
    >
      {NAV_MENU_STROKES.map((s) => (
        <line key={s.x1} x1={s.x1} y1={s.y1} x2={s.x2} y2={s.y2} />
      ))}
    </svg>
  );
}
