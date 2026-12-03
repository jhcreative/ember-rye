// DeleteButton — THE delete affordance. There is exactly one, and this is it (John, 2026-08-04).
//
// POLICY (PQ-24): every destructive row/item control in the workbench is this primitive. Never a
// text "Remove" link, never a bare trash icon that forgets its red, never a per-surface copy of
// the styling. A reader scanning a dense admin screen should be able to find "the thing that
// deletes" by shape and colour alone, and that only works if it is the same shape and colour
// every time.
//
// WHY IT OWNS ITS COLOUR. The old pattern was a shared class plus per-surface SCSS, and it had
// already drifted: some surfaces reddened on hover, one never reddened at all, and two carried
// specificity workarounds against `Button.module.scss` written months apart. A colour that is a
// SAFETY SIGNAL cannot be optional, and a signal implemented once per call site is a signal that
// will be missing somewhere.
//
// RED ON HOVER WHERE THERE IS A POINTER; RED AT REST WHERE THERE IS NOT. A touch device never
// hovers, so on a phone the hover rule would mean the warning colour is never shown at all —
// the control would look identical to every other icon right up until it deleted something. The
// media query is on `hover`/`pointer` capability rather than width alone, because a small window
// on a laptop still has a cursor and a large tablet still does not.
import type { ReactNode } from "react";

import { Button } from "./Button";
import { TrashIcon } from "../icons/TrashIcon";

import styles from "./DeleteButton.module.scss";

interface DeleteButtonProps {
  /** The accessible name, and it must name WHAT is deleted — "Remove" alone tells a screen
   *  reader nothing in a list of nine identical rows. e.g. `Remove ${page.title}`. */
  label: string;
  onClick: () => void;
  disabled?: boolean;
  /** LAYOUT ONLY — placement in a row or grid. Colour is not a caller's business; a class
   *  here that repaints the icon defeats the point of the primitive. */
  className?: string;
  /** An alternative glyph for the rare surface that needs one (a gallery tile's overlay).
   *  Defaults to the trash, which is what almost every site should use. */
  icon?: ReactNode;
}

export function DeleteButton({
  label,
  onClick,
  disabled,
  className,
  icon,
}: DeleteButtonProps) {
  return (
    <Button
      variant="icon"
      type="button"
      label={label}
      icon={icon ?? <TrashIcon />}
      disabled={disabled}
      className={className ? `${styles.del} ${className}` : styles.del}
      onClick={onClick}
    />
  );
}
