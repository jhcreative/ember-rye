import type { ReactNode } from "react";
import styles from "./status-note.module.scss";

// Honest-status note — renders a feed envelope state (stale / error / empty) as
// colour + icon + text, never colour alone (PQ-6 / color discipline). PQ-5:
// failure is spoken plainly, not hidden. `ok` renders nothing — the content
// speaks for itself.
type Status = "ok" | "empty" | "stale" | "error";

const PRESET: Record<Exclude<Status, "ok">, { icon: string; text: string }> = {
  empty: { icon: "○", text: "Nothing yet." },
  stale: { icon: "◷", text: "Showing the last good copy." },
  error: { icon: "△", text: "Couldn’t reach the source." },
};

export function StatusNote({
  status,
  children,
}: {
  status: Status;
  children?: ReactNode;
}) {
  if (status === "ok") return null;
  const preset = PRESET[status];
  return (
    <p className={`${styles.note} ${styles[status]}`} role="status">
      <span className={styles.icon} aria-hidden="true">
        {preset.icon}
      </span>
      <span>{children ?? preset.text}</span>
    </p>
  );
}
