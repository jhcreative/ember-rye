import { Label } from "./Label";
import { FieldError } from "./FieldError";
import styles from "./Textarea.module.scss";

// Textarea — a labelled multi-line control. Same engine-bound contract as
// TextInput. `mono` switches to the monospace face for the code buffers (HTML /
// SCSS / JS) in the page editor — the three uses that earn this control its place
// (Rule of Three). Controlled; the form owns the value.
interface TextareaProps {
  id: string;
  label: string;
  value: string;
  onChange: (next: string) => void;
  onBlur?: () => void;
  error?: string;
  name?: string;
  rows?: number;
  mono?: boolean;
  placeholder?: string;
  /** A live length limit mirroring a backend cap (TextInput's, 0393 cold review V-1): an
   *  over-long paste is cut at the bound instead of refused after the autosave. */
  maxLength?: number;
}

export function Textarea({
  id,
  label,
  value,
  onChange,
  onBlur,
  error,
  name,
  rows = 6,
  mono = false,
  placeholder,
  maxLength,
}: TextareaProps) {
  const errorId = `${id}-error`;
  return (
    <div className={styles.field}>
      <Label htmlFor={id}>{label}</Label>
      <textarea
        id={id}
        name={name ?? id}
        rows={rows}
        className={mono ? `${styles.input} ${styles.mono}` : styles.input}
        value={value}
        placeholder={placeholder}
        maxLength={maxLength}
        spellCheck={mono ? false : undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        onChange={(e) => onChange(e.currentTarget.value)}
        onBlur={onBlur}
      />
      <FieldError id={errorId} message={error} />
    </div>
  );
}
