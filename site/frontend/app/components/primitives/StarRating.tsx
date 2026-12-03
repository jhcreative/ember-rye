import { useState } from "react";
import styles from "./StarRating.module.scss";

// StarRating — a branded star rating. Agnostic + reusable (John, 2026-07-11):
//   • INTERACTIVE (pass `onChange`) — click a star to set the rating; hovering previews it
//     (hover the 4th → 1–4 gold, 5th grey outline). Keyboard: arrows change, the roving
//     radio-group pattern (WAI-ARIA), so it's operable without a pointer (PQ-6/PQ-10).
//   • DISPLAY (omit `onChange`) — read-only stars for the public render later.
// Amazon-review gold for filled stars, a grey OUTLINE glyph for empty — colour is never the
// only signal (the accessible name carries the number, PQ-6). No dropdown chrome.

interface StarRatingProps {
  value: number; // 0..max
  onChange?: (value: number) => void; // interactive when provided; omit → read-only
  max?: number;
  label?: string; // accessible group name when interactive
  id?: string; // ties a <label htmlFor> to the first star
}

export function StarRating({ value, onChange, max = 5, label = "Rating", id }: StarRatingProps) {
  const [hover, setHover] = useState<number | null>(null);
  const stars = Array.from({ length: max }, (_, i) => i + 1);

  // Read-only display — filled up to `value`, outline after.
  if (!onChange) {
    return (
      <span className={styles.stars} role="img" aria-label={`${value} out of ${max} stars`}>
        {stars.map((n) => (
          <span key={n} className={n <= value ? styles.filled : styles.empty} aria-hidden="true">
            {n <= value ? "★" : "☆"}
          </span>
        ))}
      </span>
    );
  }

  // Interactive — hover preview wins while hovering/focusing; otherwise show the value.
  const shown = hover ?? value;
  return (
    <span
      className={styles.stars}
      role="radiogroup"
      aria-label={label}
      onMouseLeave={() => setHover(null)}
    >
      {stars.map((n) => (
        <button
          key={n}
          type="button"
          role="radio"
          aria-checked={n === value}
          aria-label={`${n} star${n === 1 ? "" : "s"}`}
          id={id && n === 1 ? id : undefined}
          // Roving tabindex: only the checked star (or the first, when unrated) is tabbable.
          tabIndex={n === value || (value < 1 && n === 1) ? 0 : -1}
          className={styles.star}
          onMouseEnter={() => setHover(n)}
          onFocus={() => setHover(n)}
          onBlur={() => setHover(null)}
          onClick={() => onChange(n)}
          onKeyDown={(e) => {
            if (e.key === "ArrowRight" || e.key === "ArrowUp") {
              e.preventDefault();
              onChange(Math.min(max, Math.max(1, value) + 1));
            } else if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
              e.preventDefault();
              onChange(Math.max(1, value - 1));
            }
          }}
        >
          <span className={n <= shown ? styles.filled : styles.empty} aria-hidden="true">
            {n <= shown ? "★" : "☆"}
          </span>
        </button>
      ))}
    </span>
  );
}
