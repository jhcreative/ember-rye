import type { ButtonHTMLAttributes } from "react";

import { Pointer, type PointerDirection } from "./Pointer";
import styles from "./NavButton.module.scss";

export type NavButtonVariant = "muted" | "onImage" | "pill";

interface NavButtonProps
  extends Pick<
    ButtonHTMLAttributes<HTMLButtonElement>,
    | "disabled"
    | "onClick"
    | "onMouseDown"
    | "type"
    | "aria-pressed"
    | "aria-expanded"
    | "aria-controls"
  > {
  /** Pointer direction — left/right = back/forward, up/down = reorder/disclosure (ADR-0019). */
  direction: PointerDirection;
  /** The accessible name. The button names the ACTION; the Pointer is decorative. */
  label: string;
  /** Visual context: `muted` (recessed ink — the Section spine), `onImage` (white on a
   *  dark bar — float controls + the lightbox), `pill` (bordered circle — the
   *  horizontal-scroll gallery nav). */
  variant?: NavButtonVariant;
  className?: string;
}

// NavButton — the ONE directional-navigation control: the ADR-0019 Pointer glyph inside
// a real <button> with a single a11y contract (label→aria-label, disabled, optional
// aria-pressed/expanded) and three token-driven variants. Unifies what used to be rolled
// by hand in eight places (spine ↑↓, lightbox prev/next, slide ‹›, float L/R, block +
// page reorder, disclosure). 2026-06-25.
export function NavButton({
  direction,
  label,
  variant = "muted",
  className,
  type = "button",
  ...rest
}: NavButtonProps) {
  const cls = [styles.btn, styles[variant], className].filter(Boolean).join(" ");
  return (
    <button type={type} className={cls} aria-label={label} {...rest}>
      <Pointer direction={direction} />
    </button>
  );
}
