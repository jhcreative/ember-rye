import { useId, useRef, type KeyboardEvent } from "react";
import styles from "./Segmented.module.scss";

// Segmented — a single-select segmented control: a row of joined buttons where
// EXACTLY ONE is selected. The honest construct for "pick one of a small, always-
// visible set" (a visual radio group), distinct from <Tab> which is ROUTER
// navigation. Up to 5 options (PQ — a segmented control past ~5 stops being
// scannable; beyond that reach for <Select>).
//
// HONEST SEMANTICS — this is the WAI-ARIA radiogroup pattern, NOT tabs and NOT a
// nav: the control sets one VALUE, it doesn't move focus to a panel or change the
// URL. So the container is role="radiogroup" and each segment role="radio" with
// aria-checked. Keyboard model is the radio-group model (PQ-6):
//   • Arrow keys move selection between ENABLED segments (roving tabindex — only
//     the checked segment is in the tab order; Tab enters/leaves the whole group).
//   • Home/End jump to the first/last enabled segment.
//   • Disabled segments are focusable-skippable: they render but never receive
//     selection or focus, so a "coming soon" option can sit inert in the row
//     without trapping the keyboard (the Code|Blocks toggle's Blocks segment).
// Focus is visible on the segment's own edge (a11y mixin), contrast clears WCAG AA.

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  // Inert option — rendered, never selectable or focusable (e.g. a "coming next"
  // mode). The caller still owns the affordance copy via `description`.
  disabled?: boolean;
  // Optional sub-label shown under the segment (e.g. "coming next"). Decorative
  // text; the accessible name stays the `label`.
  description?: string;
}

interface SegmentedProps<T extends string> {
  // Accessible name for the group (e.g. "Editing mode"). Required — an unnamed
  // radiogroup is a screen-reader smell.
  label: string;
  // Up to 5; the API doesn't hard-cap (a runtime throw would be hostile), but the
  // type's intent and the skin assume ≤5 (design language v1).
  options: SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  // Visually hide the group label (when an adjacent <Label>/heading already names
  // it). Still in the a11y tree.
  hideLabel?: boolean;
  // Whole-control disabled: every segment renders inert (no selection change, no
  // focus), the group greys out, and aria-disabled marks it for AT. The checked
  // segment still shows as checked so the current value stays visible — used for a
  // read-only "this is fixed" control (e.g. a module page's Preset layout, ADR-0029).
  disabled?: boolean;
  className?: string;
}

export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  hideLabel,
  disabled,
  className,
}: SegmentedProps<T>) {
  const groupId = useId();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);

  // Indices of the segments a keyboard user can land on (disabled ones are skipped
  // entirely). A whole-control `disabled` leaves none focusable.
  const enabled = disabled
    ? []
    : options.map((o, i) => (o.disabled ? -1 : i)).filter((i) => i >= 0);

  function selectAt(i: number) {
    const opt = options[i];
    if (!opt || opt.disabled) return;
    refs.current[i]?.focus();
    if (opt.value !== value) onChange(opt.value);
  }

  function onKeyDown(e: KeyboardEvent<HTMLButtonElement>, currentIndex: number) {
    // Position of the focused segment within the ENABLED set, so arrows step over
    // disabled segments without landing on them.
    const pos = enabled.indexOf(currentIndex);
    if (pos < 0) return;
    let nextPos = pos;
    switch (e.key) {
      case "ArrowRight":
      case "ArrowDown":
        nextPos = (pos + 1) % enabled.length;
        break;
      case "ArrowLeft":
      case "ArrowUp":
        nextPos = (pos - 1 + enabled.length) % enabled.length;
        break;
      case "Home":
        nextPos = 0;
        break;
      case "End":
        nextPos = enabled.length - 1;
        break;
      default:
        return; // not a key we handle — let it through
    }
    e.preventDefault();
    selectAt(enabled[nextPos]);
  }

  return (
    <div
      role="radiogroup"
      aria-label={label}
      aria-labelledby={hideLabel ? undefined : groupId}
      aria-disabled={disabled || undefined}
      className={[styles.group, disabled ? styles.disabled : null, className]
        .filter(Boolean)
        .join(" ")}
    >
      {options.map((opt, i) => {
        const checked = opt.value === value;
        return (
          <button
            key={opt.value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            disabled={opt.disabled || disabled}
            // Roving tabindex: only the checked segment is tabbable, so Tab moves
            // into the group once and arrows drive selection within it. A
            // whole-control disable removes everything from the tab order.
            tabIndex={!disabled && checked ? 0 : -1}
            className={styles.segment}
            onClick={() => selectAt(i)}
            onKeyDown={(e) => onKeyDown(e, i)}
          >
            <span className={styles.segmentLabel}>{opt.label}</span>
            {opt.description ? (
              <span className={styles.segmentNote}>{opt.description}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
