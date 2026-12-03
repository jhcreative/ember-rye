import type { ReactNode } from "react";
import type { Gap } from "./models";
import styles from "./Cluster.module.scss";

// Cluster — items flowing left-to-right that WRAP to new lines as space runs out
// (tag lists, chip rows). Gap applies on both axes.
interface ClusterProps {
  gap?: Gap;
  children: ReactNode;
}

export function Cluster({ gap = "narrow", children }: ClusterProps) {
  return <div className={`${styles.cluster} ${styles[gap]}`}>{children}</div>;
}
