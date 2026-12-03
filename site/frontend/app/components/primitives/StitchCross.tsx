import styles from "./StitchCross.module.scss";

// StitchCross — the "add" mark for the editor's authoring surfaces (ADR-0030). The add
// sibling to Pointer: one learned mark, signifying "add" at two altitudes (outer block
// insert, inner element add). It sits on the saddle-stitch seam; the "open the stitch"
// motion (beat 1) is where Tailor's identity rides, not the static glyph.
//
// THE MARK IS TYPOGRAPHIC (John, 2026-07-03): a real `+` set in the brand display face,
// the display face — the SAME cut as the brand-mark "T" and the stat numerals (ADR-0025).
// We looked at a hand-drawn line-art plus first; the typographic plus is "cut from the
// same thread" in the truest sense — the same PEN that drew the wordmark drew this — and
// it inherits real type craft (stroke modulation, cut terminals) a geometric plus can't.
// At 20px on the fine seam, 800 reads present-but-refined; the lighter 500 receded too
// far to find (a plus you can't find is a failed affordance), so 800 (the brand cut) it is.
//
// WHY A PLUS AND NOT AN ✕: ✕ is the universal close/delete glyph — the wrong signifier
// for "add" (Norman: the signifier must signify the action). The plus is upright and calm.
//
// DECORATIVE BY CONSTRUCTION (aria-hidden): meaning lives on the HOST <button> (its
// accessible name — "Add a block here"), never on the glyph. `currentColor` + a 1em box,
// sizing and colouring from the host text. Static here; the seam/entrance motion lands on
// the consumers in a later beat.
interface StitchCrossProps {
  className?: string;
}

export function StitchCross({ className }: StitchCrossProps) {
  const cls = [styles.stitchCross, className].filter(Boolean).join(" ");
  // A literal "+" glyph — decorative, so aria-hidden and not exposed to the a11y tree.
  return (
    <span className={cls} aria-hidden="true">
      +
    </span>
  );
}
