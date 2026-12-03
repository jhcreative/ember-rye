import styles from "./Value.module.scss";

// Value — the datum atom that pairs with <Label>. Two treatments:
//   • default  — prominent: the display face display, ~1.5× the label, black. For
//     display/editable values.
//   • readonly — the read-only convention: Roboto Condensed, 1.2× the label, a
//     weight heavier than the label, body grey. For metadata, dates, anything
//     not editable — reuse it everywhere read-only so those fields read alike.
// Children are CAPPED to scalar shapes — a value is a string or number.
interface ValueProps {
  children: string | number;
  variant?: "default" | "readonly";
}

export function Value({ children, variant = "default" }: ValueProps) {
  return <span className={`${styles.value} ${styles[variant]}`}>{children}</span>;
}
