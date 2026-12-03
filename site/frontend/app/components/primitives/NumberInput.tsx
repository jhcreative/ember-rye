import { useId, type ChangeEvent } from "react";

import styles from "./NumberInput.module.scss";

// NumberInput — a compact, branded integer input matching the canon field style: the
// uppercase caption label STACKED above the box, left-justified (like TextInput). For a
// small bounded count (a display window, a quantity), where a full-width text field or a
// long dropdown are both wrong. Controlled: `value` is a number or null (null = empty /
// "use the default"); clears to null so a caller can fall back. The entered number is
// right-justified toward the native increment arrows.
//
// Accessible name: pass a visible `label` (the canon stacked caption) OR an `ariaLabel`
// when an adjacent caption already names it (PQ-10 pointer/AT parity).

interface NumberInputProps {
  value: number | null;
  onChange: (next: number | null) => void;
  min?: number;
  max?: number;
  /** The canon uppercase caption, stacked above the box. */
  label?: string;
  /** Accessible name when there's no visible `label`. */
  ariaLabel?: string;
  /** Shown when the field is empty (value null) — e.g. the default it falls back to. */
  placeholder?: string;
  id?: string;
  /** Where the caption sits. `"stacked"` (default) — in flow above the box with the 3px
   *  gap every TextInput/Select has, so a NumberInput lines up with the fields beside it in
   *  a form (John, 2026-09-20: the Commerce tab's count sat higher than the row it belongs
   *  to). `"floating"` — out of flow above the box, so a CONTROL ROW can centre the box
   *  against adjacent text (the media block's "name · Show N · Replace" line). */
  labelPlacement?: "stacked" | "floating";
}

export function NumberInput({
  value,
  onChange,
  min,
  max,
  label,
  ariaLabel,
  placeholder,
  id,
  labelPlacement = "stacked",
}: NumberInputProps) {
  const autoId = useId();
  const inputId = id ?? autoId;

  const clamp = (n: number): number => {
    let out = n;
    if (min != null) out = Math.max(min, out);
    if (max != null) out = Math.min(max, out);
    return out;
  };

  const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
    const raw = e.currentTarget.value.trim();
    if (raw === "") {
      onChange(null);
      return;
    }
    const n = parseInt(raw, 10);
    onChange(Number.isNaN(n) ? null : clamp(n));
  };

  return (
    <div className={`${styles.field}${labelPlacement === "floating" ? ` ${styles.floating}` : ""}`}>
      {label ? (
        <label htmlFor={inputId} className={styles.label}>
          {label}
        </label>
      ) : null}
      <input
        id={inputId}
        className={styles.input}
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        value={value ?? ""}
        placeholder={placeholder}
        aria-label={label ? undefined : ariaLabel}
        onChange={handleChange}
      />
    </div>
  );
}
