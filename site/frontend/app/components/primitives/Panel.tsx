import type { ReactNode } from "react";
import styles from "./Panel.module.scss";

// Panel — a flat, bordered content surface with an optional header (eyebrow +
// title + actions). Content stays flat (ADR-0012 / ADR-0014): the border, not a
// shadow, does the separating. Groups related content on a page.
interface PanelProps {
  title?: string;
  eyebrow?: string;
  actions?: ReactNode;
  children: ReactNode;
}

export function Panel({ title, eyebrow, actions, children }: PanelProps) {
  const hasHeader = Boolean(title || eyebrow || actions);
  return (
    <section className={styles.panel}>
      {hasHeader ? (
        <header className={styles.header}>
          <div>
            {eyebrow ? <p className={styles.eyebrow}>{eyebrow}</p> : null}
            {title ? <h3 className={styles.title}>{title}</h3> : null}
          </div>
          {actions ? <div>{actions}</div> : null}
        </header>
      ) : null}
      {children}
    </section>
  );
}
