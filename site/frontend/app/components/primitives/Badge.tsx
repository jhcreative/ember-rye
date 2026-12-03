import type { ReactNode } from "react";
import styles from "./Badge.module.scss";

// Badge — a stoplight status pill. ONE input drives it: `status` picks the colour.
// Everything else is automatic:
//   • default (outline) — status-coloured text + a matching border on white,
//     weight 500.
//   • background — solid status colour with white text at weight 700, so
//     white-on-colour stays legible. EXCEPTION: amber is too light for white
//     text — amber + background is BLACK text (weight 500) on amber, amber border.
// Colour is never the only signal — a badge always carries text (PQ-6).
export type BadgeStatus = "green" | "amber" | "red" | "neutral" | "disabled";

interface BadgeProps {
  status: BadgeStatus;
  children: ReactNode;
  background?: boolean;
}

export function Badge({ status, children, background = false }: BadgeProps) {
  const cls = [styles.badge, styles[status], background ? styles.filled : null]
    .filter(Boolean)
    .join(" ");
  return <span className={cls}>{children}</span>;
}
