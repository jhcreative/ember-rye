import type { ReactNode } from "react";
import type { Gap } from "./models";
import styles from "./Inline.module.scss";

// Inline — items on a single row, vertically centred, no wrap (a label and its
// control, an icon and its text). Reach for Cluster when wrapping is wanted.
interface InlineProps {
  gap?: Gap;
  children: ReactNode;
}

export function Inline({ gap = "narrow", children }: InlineProps) {
  return <div className={`${styles.inline} ${styles[gap]}`}>{children}</div>;
}
