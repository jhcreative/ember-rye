import { useId, useRef } from "react";

import { Label } from "./Label";
import styles from "./ColorInput.module.scss";

// ColorInput — THE colour-selection control. An uppercase caption, a large native
// swatch/picker beside its hex field (both bound to ONE value), and an optional
// status line below. Use it ANYWHERE a colour is chosen (the HERO-01 brand palette
// and onward) so every colour surface reads identically — no raw <input type=color>.
//
// Controlled: the parent owns the value; this is a pure view (one-way data flow).
// The swatch's native input needs a valid #rrggbb at all times, so while the hex
// field holds an invalid intermediate (mid-type) the swatch holds the LAST VALID
// colour rather than flashing the browser's black default — derived in a render-time
// ref cache, so no hardcoded fallback colour lives here (colour-discipline).
const HEX = /^#[0-9a-fA-F]{6}$/;

export interface ColorStatus {
  label: string;
  tone: "muted" | "danger";
}

interface ColorInputProps {
  label: string;
  value: string;
  onChange: (next: string) => void;
  status?: ColorStatus;
  id?: string; // ties <label for> ↔ the hex field; defaults to a generated id
}

export function ColorInput({ label, value, onChange, status, id }: ColorInputProps) {
  const auto = useId();
  const hexId = id ?? auto;
  // Last-valid swatch colour: only advance it when the value is a complete hex, so a
  // mid-type "#1E2A3" doesn't blank the swatch to the browser default.
  const lastValid = useRef(value);
  if (HEX.test(value)) lastValid.current = value.toLowerCase();

  return (
    <div className={styles.field}>
      <Label htmlFor={hexId}>{label}</Label>
      <div className={styles.row}>
        <input
          type="color"
          className={styles.swatch}
          aria-label={`${label} colour picker`}
          value={lastValid.current}
          onChange={(e) => onChange(e.currentTarget.value)}
        />
        <div className={styles.meta}>
          <input
            id={hexId}
            type="text"
            className={styles.hex}
            value={value}
            onChange={(e) => onChange(e.currentTarget.value)}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
          />
          {status ? (
            <p className={styles.status} data-tone={status.tone} data-wb-role="status">
              {status.label}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
