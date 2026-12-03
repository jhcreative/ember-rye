import type { CSSProperties, ReactNode } from "react";
import type { Gap } from "./models";
import styles from "./Stack.module.scss";

// Stack — vertical flow with a consistent gap. The default reading-surface
// primitive: headings, paragraphs, and blocks stacked in source order.
interface StackProps {
  gap?: Gap;
  children: ReactNode;
  /** Optional inline overrides for the wrapper (e.g. a host making it a fixed-height
   *  scroll region). */
  style?: CSSProperties;
}

export function Stack({ gap = "medium", children, style }: StackProps) {
  return (
    <div className={`${styles.stack} ${styles[gap]}`} style={style}>
      {children}
    </div>
  );
}
