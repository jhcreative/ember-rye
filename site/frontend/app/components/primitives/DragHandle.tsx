import { useEffect, useRef, useState } from "react";

import styles from "./DragHandle.module.scss";
import { clampValue, nextValueForKey } from "./drag-handle-math";

// DragHandle — the reusable left/right drag affordance (the handle UI itself),
// DECOUPLED from any layout. A `role="slider"` grip with pointer + keyboard parity
// (PQ-10) and an optional readout pill. The host owns all measuring/clamping context
// and passes `min`/`max` as plain numbers — the primitive never reads a container's
// width. Consumers: the Blocks block-stack width preview (one preview window) and the
// Code editor column dividers (one per boundary); future left/right-drag compositions
// reuse it without re-implementing the grip mechanics.
//
// Orientation is horizontal (ew-resize) only for now — both current consumers drag on
// the x-axis. A vertical variant can be added when a y-axis consumer appears.
export interface DragHandleProps {
  /** Current size (px) of whatever the host resizes. */
  value: number;
  /** Host-measured lower bound. */
  min: number;
  /** Host-measured upper bound (the room). */
  max: number;
  onChange: (next: number) => void;
  ariaLabel: string;
  /** When provided, a readout pill rides the handle showing this text. */
  readout?: (value: number) => string;
  /** Slider value-text for assistive tech (defaults to none). */
  ariaValueText?: (value: number) => string;
  orientation?: "horizontal";
  /** ←/→ step (default 10). */
  step?: number;
  /** Shift+←/→ step (default 50). */
  shiftStep?: number;
  /** Home target (default `min`). */
  homeValue?: number;
  /** End target (default `max`). */
  endValue?: number;
  /** Host positioning hook (absolute edge rail, inline divider, …). */
  className?: string;
  /** Pointer sensitivity: `value` changes by `gain × cursorΔ` (keyboard steps are
   *  unaffected). Use 2 when the handle rides the right edge of a CENTRED element — the
   *  edge moves half the width change, so 2× keeps the edge pinned to the cursor. */
  gain?: number;
  /** When set, Enter/Space fire this instead of moving the slider — for a divider that
   *  also OPENS/CLOSES a collapsible panel (arrows still resize). */
  onToggle?: () => void;
  disabled?: boolean;
}

export function DragHandle({
  value,
  min,
  max,
  onChange,
  ariaLabel,
  readout,
  ariaValueText,
  orientation = "horizontal",
  step = 10,
  shiftStep = 50,
  homeValue,
  endValue,
  className,
  gain = 1,
  onToggle,
  disabled = false,
}: DragHandleProps) {
  const [active, setActive] = useState(false);

  // The window pointer listeners are bound ONCE (mount) but must act on the LATEST
  // value/min/max/onChange/gain — keep them in a ref so the listeners never close over a
  // stale render. (The original WidthHandle papered over this with an
  // exhaustive-deps eslint-disable; this is the honest fix.)
  const latest = useRef({ min, max, onChange, gain });
  latest.current = { min, max, onChange, gain };
  const drag = useRef<{ startX: number; startValue: number } | null>(null);

  useEffect(() => {
    function onMove(e: PointerEvent) {
      const d = drag.current;
      if (!d) return;
      const cur = latest.current;
      cur.onChange(clampValue(d.startValue + cur.gain * (e.clientX - d.startX), cur.min, cur.max));
    }
    function onUp() {
      if (!drag.current) return;
      drag.current = null;
      setActive(false);
      document.body.style.removeProperty("cursor");
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, []);

  const home = homeValue ?? min;
  const end = endValue ?? max;

  return (
    <div
      className={className ? `${styles.handle} ${className}` : styles.handle}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={ariaLabel}
      aria-orientation={orientation}
      aria-valuemin={Math.round(min)}
      aria-valuemax={Math.round(Math.max(min, max))}
      aria-valuenow={Math.round(value)}
      aria-valuetext={ariaValueText ? ariaValueText(value) : undefined}
      aria-disabled={disabled || undefined}
      data-disabled={disabled || undefined}
      data-active={active || undefined}
      onPointerDown={(e) => {
        if (disabled) return;
        e.preventDefault();
        drag.current = { startX: e.clientX, startValue: value };
        setActive(true);
        document.body.style.cursor = "ew-resize";
      }}
      onFocus={() => {
        if (!disabled) setActive(true);
      }}
      onBlur={() => {
        // Don't drop the active state out from under an in-flight pointer drag.
        if (!drag.current) setActive(false);
      }}
      onKeyDown={(e) => {
        if (disabled) return;
        // Enter/Space toggle the collapsible host (when wired) rather than nudging the
        // slider — arrows keep resizing. A slider ignores these keys otherwise, so this
        // adds an affordance without stealing one.
        if (onToggle && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          onToggle();
          return;
        }
        const next = nextValueForKey(e.key, {
          value,
          min,
          max,
          step,
          shiftStep,
          homeValue: home,
          endValue: end,
          shiftKey: e.shiftKey,
        });
        if (next === null) return;
        e.preventDefault();
        onChange(next);
      }}
    >
      <span className={`${styles.grip} tlr-drag-grip`} aria-hidden="true" />
      {readout ? (
        <span
          className={`${styles.readout} tlr-drag-readout`}
          data-shown={active || undefined}
          aria-hidden="true"
        >
          <span className="tlr-drag-readout-text">{readout(value)}</span>
        </span>
      ) : null}
    </div>
  );
}
