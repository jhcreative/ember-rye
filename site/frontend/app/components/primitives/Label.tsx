import type { ReactNode } from "react";
import styles from "./Label.module.scss";

// Label — the caption atom. Roboto Condensed, uppercase, accessible muted grey
// (clearly not black, ~7:1 on white), smallest viable size. Pairs with <Value>
// (label on top, value below). Pass `htmlFor` to bind it to a form control — that
// renders a real <label for=…> association (accessibility, PQ-6); without it, a
// plain caption <span>.
//
// REQUIRED IS MARKED; OPTIONAL IS SILENT (John, 2026-07-31). A form full of "(optional)"
// suffixes spends words on the common case and makes every label longer to read. The
// EXCEPTIONAL case is the one worth marking, so a required field carries a red asterisk and
// an optional field says nothing at all — the absence is the information (PQ-2).
interface LabelProps {
  htmlFor?: string;
  /** Render the required marker. Controls pass their own `required` straight through, so a
   *  field that is genuinely required is marked without a second per-site decision to keep
   *  in sync with the one the control already made. */
  required?: boolean;
  children: ReactNode;
}

// The asterisk is DECORATIVE to assistive tech: the control itself carries `required` /
// `aria-required`, which is what a screen reader announces. Marking it aria-hidden avoids
// reading "star" after every required label — the same fact twice, the second time as noise.
function RequiredMark() {
  return (
    <span className={styles.required} aria-hidden="true">
      *
    </span>
  );
}

export function Label({ htmlFor, required, children }: LabelProps) {
  if (htmlFor !== undefined) {
    return (
      <label className={styles.label} htmlFor={htmlFor}>
        {children}
        {required ? <RequiredMark /> : null}
      </label>
    );
  }
  return (
    <span className={styles.label}>
      {children}
      {required ? <RequiredMark /> : null}
    </span>
  );
}
