import { DeleteButton, Pointer } from "../primitives";
import {
  type FloatPlacement,
  type FloatWidth,
} from "../../lib/section/section-model";

// FloatControls (AC-3 / AC-4) — the controls a SELECTED float shows: ONE Pointer
// L/R side toggle, and (desktop only) the 300/400/600 width choice. The "one float
// setting" rule (Jony §9): side is always offered; width is offered only on a
// desktop measure (>900px) because a 600 float doesn't fit a narrower column.
//
// The L/R toggle is built from the Pointer PRIMITIVE (ADR-0019), NOT a chevron and
// NOT a dropdown — a single button that flips the side. The Pointer glyph is
// decorative (aria-hidden by construction); the semantics live on the button's
// aria-label/aria-pressed (the host owns meaning — ADR-0019). Pointer parity
// (PQ-10): every control is a real <button>, click- and keyboard-operable. Depth
// through contrast (PQ-11): the chosen width reads pressed (forward); the other
// recedes. The control docks AT the float (top-is-content, controls at the work —
// PQ-9), never a pinned ribbon.
//
// RESTYLED (John, 2026-08-15) off a dark overlay pill — that voice belonged to an
// earlier control language this editor has already moved past everywhere else. Now
// matches the CTA frame's image controls (CtaFrameFields.tsx / .tlr-cta-image-*):
// blue-on-white, and Remove routes through DeleteButton (PQ-24) instead of a text
// label — the one delete affordance, same shape and colour it has everywhere else
// in the workbench, not a per-surface word.

interface FloatControlsProps {
  placement: FloatPlacement;
  floatWidth: FloatWidth;
  /** True on a desktop measure (>900px) — only then is the 300/400/600 choice offered
   *  (AC-4); below it the float is composed by the system and width is moot. */
  showWidth: boolean;
  onSetPlacement: (placement: FloatPlacement) => void;
  onSetWidth: (width: FloatWidth) => void;
  onRemove: () => void;
}

const WIDTHS: FloatWidth[] = [300, 400, 600];

export function FloatControls({
  placement,
  floatWidth,
  showWidth,
  onSetPlacement,
  onSetWidth,
  onRemove,
}: FloatControlsProps) {
  // The toggle FLIPS the side — one control, two states (not two buttons). The
  // Pointer points to the side the image will MOVE to when pressed (the action /
  // destination, matching the aria-label) — not the side it currently sits on. The
  // glyph rotates on click (ADR-0019 rotate-not-morph).
  const isLeft = placement === "float-left";
  const otherLabel = isLeft ? "Move image to the right" : "Move image to the left";

  return (
    <div
      className="tlr-float-controls"
      role="group"
      aria-label="Image placement"
      // Operating a control must not steal the editor selection (pointer parity —
      // clicking the toggle moves the float, the caret stays put).
      onMouseDown={(e) => e.preventDefault()}
    >
      <button
        type="button"
        className="tlr-float-side-toggle"
        // The button names the ACTION (move to the other side); the current side is
        // exposed via aria-pressed-style state for AT, the Pointer is decorative.
        aria-label={otherLabel}
        data-side={isLeft ? "left" : "right"}
        onClick={() => onSetPlacement(isLeft ? "float-right" : "float-left")}
      >
        <Pointer direction={isLeft ? "right" : "left"} />
      </button>

      {showWidth ? (
        <div className="tlr-float-width" role="group" aria-label="Image width">
          {WIDTHS.map((w) => {
            const pressed = floatWidth === w;
            return (
              <button
                key={w}
                type="button"
                className="tlr-float-width-item"
                aria-pressed={pressed}
                data-pressed={pressed || undefined}
                onClick={() => onSetWidth(w)}
              >
                {w}
              </button>
            );
          })}
        </div>
      ) : null}

      <DeleteButton label="Remove image" onClick={onRemove} />
    </div>
  );
}
