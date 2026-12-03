import { FieldError } from "./FieldError";
import styles from "./Checkbox.module.scss";

// Checkbox — a labelled boolean control. Engine-bound like the others, but its
// value is a BOOLEAN: `<Checkbox label="Featured" {...form.field("featured")} />`
// only type-checks when the bound field is boolean (the engine's per-field typing
// catches a string/boolean mismatch). Label sits beside the box, the whole row is
// the click target via the <label> association (PQ-6).
interface CheckboxProps {
  id: string;
  label: string;
  value: boolean;
  onChange: (next: boolean) => void;
  onBlur?: () => void;
  error?: string;
  name?: string;
  /** Keep the label for assistive tech but don't draw it: a table column's header already names
   *  the box (the Coupons grid, BACKLOG-0299). Same contract as TextInput's and Select's. */
  hideLabel?: boolean;
}

export function Checkbox({
  id,
  label,
  value,
  onChange,
  onBlur,
  error,
  name,
  hideLabel,
}: CheckboxProps) {
  const errorId = `${id}-error`;
  return (
    <div className={styles.field}>
      <label className={styles.row} htmlFor={id}>
        <input
          id={id}
          name={name ?? id}
          type="checkbox"
          className={styles.box}
          checked={value}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(e) => onChange(e.currentTarget.checked)}
          onBlur={onBlur}
        />
        <span className={hideLabel ? styles.srOnly : styles.caption}>{label}</span>
      </label>
      <FieldError id={errorId} message={error} />
    </div>
  );
}
