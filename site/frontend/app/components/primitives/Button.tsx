import type { MouseEventHandler, ReactNode } from "react";
import { Link } from "./router";
import styles from "./Button.module.scss";

// Button — THE button primitive. Three variants, one component, because they
// share everything that makes a button a button (focusable, disable-able,
// keyboard-operable, fires one action) — so they stay consistent by construction.
//
//   1. solid — primary/submit. Brand-color bg + a WCAG-safe white/black label,
//      or the accessible-blue fallback when the brand can't carry text (gate in
//      lib/contrast → CSS vars in root.tsx).
//   2. text  — secondary / inline. No chrome, bold, brand-or-blue text. Use it
//      inline in prose or as a standalone secondary action.
//   3. icon  — icon-only, square, ≥44px touch target, holds an SVG.
//
// Two best-practice rules baked in:
//   • SEMANTIC ELEMENT BY INTENT — `href` present → <a> (navigation); absent →
//     <button> (action). We never fake one with the other.
//   • ICON BUTTONS NEED A NAME — the `icon` variant REQUIRES `label` (→ aria-label);
//     the discriminated-union types make a label-less icon button a compile error.

interface CommonProps {
  href?: string; // present → <a> (navigation); absent → <button> (action)
  to?: string; // internal route → React Router <Link> with the button skin (client nav)
  target?: string; // <a> only — e.g. "_blank" to open the public view in a new tab
  rel?: string; // <a> only — pair with target="_blank" → "noreferrer"
  onClick?: MouseEventHandler;
  disabled?: boolean;
  /** Unavailable but still focusable (`aria-disabled`, the click a no-op): for a control that
   *  stops being available UNDER the focus it holds — a Move up that reaches the top — where a
   *  native `disabled` would drop the keyboard user's focus to the page (v1.1.1 review M-2). */
  ariaDisabled?: boolean;
  type?: "button" | "submit"; // <button> only
  className?: string;
  // tone — semantic colour role. "danger" = a destructive action (delete); reads
  // in the error hue. Default is the normal brand/neutral treatment.
  tone?: "default" | "danger";
}

type TextualButton = CommonProps & { variant?: "solid" | "text"; children: ReactNode };
type IconButton = CommonProps & { variant: "icon"; icon: ReactNode; label: string };
export type ButtonProps = TextualButton | IconButton;

export function Button(props: ButtonProps) {
  const variant = props.variant ?? "solid";
  const cls = [
    styles.button,
    styles[variant],
    props.tone === "danger" && styles.danger,
    props.className,
  ]
    .filter(Boolean)
    .join(" ");

  const content =
    props.variant === "icon" ? (
      <span className={styles.glyph} aria-hidden="true">
        {props.icon}
      </span>
    ) : (
      props.children
    );
  const ariaLabel = props.variant === "icon" ? props.label : undefined;

  // Internal navigation → React Router <Link> (client-side nav) with the button
  // skin. This is how a button-styled control routes without a full reload.
  if (props.to !== undefined) {
    return (
      <Link className={cls} to={props.to} onClick={props.onClick} aria-label={ariaLabel}>
        {content}
      </Link>
    );
  }
  // External / non-router navigation → <a>. The correct element for a real URL.
  if (props.href !== undefined) {
    return (
      <a
        className={cls}
        href={props.href}
        target={props.target}
        rel={props.rel}
        onClick={props.onClick}
        aria-label={ariaLabel}
      >
        {content}
      </a>
    );
  }
  return (
    <button
      className={cls}
      type={props.type ?? "button"}
      onClick={props.ariaDisabled ? undefined : props.onClick}
      disabled={props.disabled}
      aria-disabled={props.ariaDisabled || undefined}
      aria-label={ariaLabel}
    >
      {content}
    </button>
  );
}
