import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { Label } from "./Label";
import { FieldError } from "./FieldError";
import { Pointer } from "./Pointer";
import styles from "./Select.module.scss";

export interface SelectOption {
  label: string; // what the user reads
  value: string; // what the form submits (the id/value, distinct from the text)
  /** Show the option but refuse to select it — for a choice that EXISTS yet is not
   *  available to this site right now (an ESP with no credential wired). Hiding it would
   *  be a lie by omission ("we don't support Mailchimp"); offering it and then failing the
   *  save would be a lying affordance (PQ-18). Shown, greyed, unselectable, with `hint`
   *  saying why — the honest third option. */
  disabled?: boolean;
  /** A short reason shown beside a disabled option ("not connected"). Ignored otherwise. */
  hint?: string;
}

// Select — a HAND-ROLLED single-select combobox (no native <select>, no library).
// Same two binding modes as TextInput so forms read as one set of controls:
//   • CONTROLLED (engine): `<Select label="Parent" options={…} {...form.field("parent_slug")} />`
//   • UNCONTROLLED (plain Form POST): `<Select label="Parent" name="parent_slug" options={…} defaultValue="" />`
//
// The trigger reads exactly like a TextInput (same face/size/border/focus). The popup
// is PORTALED to the document root so a scrolling/overflow ancestor can never clip it,
// and it flips above/below + clamps horizontally to stay inside the viewport. The
// current selection carries a check. Full keyboard + ARIA combobox semantics (PQ-6).
//
// SELECT POLICY (John, 2026-07-09) — a click ALWAYS opens the option list, showing
// options BEFORE any typing, in BOTH modes. A field with a dropdown arrow that shows
// nothing until you type reads as broken; the arrow must open on click, full stop.
// The two modes now differ ONLY in placeholder semantics, not in the open affordance:
//   • mode="select" (default) — a short, enumerable set (Service, parent page,
//     placement). The placeholder is prepended as a selectable value="" "(none)" row.
//   • mode="autocomplete" — a longer scan-and-type set (US states, tags). Same
//     click-to-open + chevron; the placeholder is a TYPE PROMPT ("Search states…")
//     and is NOT injected as a "(none)" row (reset via a Clear control instead).
// Both show the Pointer chevron (every field opens on click, so the arrow is honest)
// and typing filters the list in place. For a very long set the list caps its visible
// height and scrolls — a click never needs to "load them all" up front.
interface SelectProps {
  label: string;
  /** Keep the label for assistive tech but hide it visually — e.g. a chip-multiselect
   *  whose group already carries the visible caption (the inner "Add another" is noise). */
  hideLabel?: boolean;
  id?: string; // defaults to `name`
  name?: string;
  value?: string; // controlled (paired with onChange)
  defaultValue?: string; // uncontrolled (plain Form POST)
  onChange?: (next: string) => void;
  onBlur?: () => void; // engine "touched" signal — fired when the popup closes
  error?: string;
  options: SelectOption[];
  placeholder?: string; // select: the value="" choice + empty hint. autocomplete: the type prompt.
  required?: boolean;
  mode?: "select" | "autocomplete"; // see the AUTOCOMPLETE/SELECT POLICY above. Default "select".
  /** Render the control as static / non-interactive — it shows its current label but
   *  can't be opened or changed (e.g. the home page's fixed "Home" placement, D-01).
   *  The hidden input still carries the value for a plain Form POST. */
  disabled?: boolean;
  /** Extra class on the field root — a width rule to size the control to its content rather
   *  than the shared 300px field width, in EITHER direction: narrower with a `max-width` on
   *  the root (`.tlr-states-field`), wider with `--tlr-select-max: <n>px` plus a root `width`
   *  to grow into (`.tlr-item-fold-gallery-field`) — the inner control reads that property. */
  className?: string;
  /** `cell` (BACKLOG-0186): the SAME combobox — popup, keyboard, ARIA, check, viewport
   *  flip — sized for a table cell rather than a form field. No label block (the `label`
   *  is the control's accessible name), no form measure (the control fills its cell and
   *  the trigger takes the filter row's height), no hidden POST input, no FieldError.
   *  One combobox in the workbench, not two: the table's column filter was the browser's
   *  own `<select>` — its own face, row height, colours, no motion, the OS wheel on a
   *  phone — the one control in the workbench that did not look or behave like the rest. */
  variant?: "field" | "cell";
}

// Fallback row height (px) for the FIRST placement decision, before the list is
// measured. Real height is measured once rendered (see the layout effect).
const ROW_FALLBACK = 40;
const VIEWPORT_PAD = 8; // keep the popup this far from the window edge

interface PopupPos {
  left: number;
  width: number;
  // Anchor by top (opens downward) or bottom (opens upward) so we never need the
  // popup's height to place it.
  top?: number;
  bottom?: number;
  /** The TRIGGER's resolved font-size, carried across the portal (John, 2026-08-03).
   *  The listbox is portaled to <body>, so it inherits nothing from the field it belongs to
   *  and no ancestor-scoped rule can reach it — a `.tlr-admin` rule silently never matches,
   *  which left a 14px trigger wearing a 16.5px menu in the editor. Rather than teach the
   *  menu about editor context (and then about every other context), it simply reads
   *  whatever size its own trigger resolved to. Measured here because `computePos` is
   *  already reading this element's box, so it costs no extra layout pass and re-resolves
   *  on the same reflows. */
  fontSize: string;
}

export function Select({
  label,
  hideLabel,
  id,
  name,
  value,
  defaultValue,
  onChange,
  onBlur,
  error,
  options,
  placeholder,
  required,
  mode = "select",
  disabled,
  className,
  variant = "field",
}: SelectProps) {
  const isCell = variant === "cell";
  const reactId = useId();
  const fieldId = id ?? name ?? reactId;
  const listboxId = `${fieldId}-listbox`;
  const errorId = `${fieldId}-error`;
  const optionId = (i: number) => `${fieldId}-opt-${i}`;
  const isAutocomplete = mode === "autocomplete";

  // select: the placeholder is the leading value="" choice ("(none — top-level)"),
  // selectable in the list AND naming the empty state. autocomplete: it is only the
  // type prompt — no "(any)" row is injected (reset is a Clear control's job).
  const allOptions: SelectOption[] =
    placeholder !== undefined && !isAutocomplete
      ? [{ value: "", label: placeholder }, ...options]
      : options;

  const isControlled = value !== undefined;
  const [internal, setInternal] = useState(defaultValue ?? "");
  const currentValue = isControlled ? value : internal;
  const selected = allOptions.find((o) => o.value === currentValue);
  const displayLabel = selected?.label ?? "";

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [pos, setPos] = useState<PopupPos | null>(null);
  const [listMaxH, setListMaxH] = useState<number | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const listboxRef = useRef<HTMLUListElement>(null);

  // Filter is a plain case-insensitive substring on the label. An empty query
  // shows everything (the just-opened state).
  const filtered =
    open && query.trim()
      ? allOptions.filter((o) => o.label.toLowerCase().includes(query.trim().toLowerCase()))
      : allOptions;

  // --- positioning: portal, flip above/below, clamp horizontally -------------
  const computePos = useCallback((): PopupPos | null => {
    const el = inputRef.current;
    if (!el || typeof window === "undefined") return null;
    const r = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = r.width;
    const left = Math.max(VIEWPORT_PAD, Math.min(r.left, vw - width - VIEWPORT_PAD));
    const spaceBelow = vh - r.bottom;
    const spaceAbove = r.top;
    const need = Math.min(filtered.length || 1, 5) * ROW_FALLBACK + 2;
    // Open upward only when below can't hold it AND above has more room.
    const placeAbove = spaceBelow < need && spaceAbove > spaceBelow;
    const fontSize = window.getComputedStyle(el).fontSize;
    return placeAbove
      ? { left, width, bottom: vh - r.top, fontSize }
      : { left, width, top: r.bottom, fontSize };
  }, [filtered.length]);

  const setValueAndEmit = (v: string) => {
    if (!isControlled) setInternal(v);
    onChange?.(v);
  };

  const close = useCallback(() => {
    setOpen(false);
    setQuery("");
    onBlur?.();
  }, [onBlur]);

  const openList = () => {
    if (open || disabled) return; // a disabled field never opens (D-01)
    setQuery("");
    // Start the highlight on the current selection so ↑/↓ continues from there.
    const idx = allOptions.findIndex((o) => o.value === currentValue);
    setActiveIndex(idx >= 0 ? idx : 0);
    setPos(computePos()); // compute BEFORE first popup render → no flicker
    setOpen(true);
  };

  const choose = (opt: SelectOption | undefined) => {
    // A disabled option is inert on EVERY path — click, Enter, and any future one. Gated
    // here, in the single commit point, rather than at each call site, so a new selection
    // route cannot bypass it.
    if (!opt || opt.disabled) return;
    setValueAndEmit(opt.value);
    close();
    inputRef.current?.focus();
  };

  // Arrow keys step OVER disabled options rather than parking on one. A highlight that
  // lands somewhere Enter does nothing reads as a broken control to a keyboard user —
  // the pointer equivalent of PQ-10, which mouse users get for free by not clicking it.
  const nextEnabled = (from: number, step: 1 | -1): number => {
    for (let i = from; i >= 0 && i < filtered.length; i += step) {
      if (!filtered[i].disabled) return i;
    }
    return from >= filtered.length || from < 0 ? 0 : from;
  };

  // Reposition + measure while open; close on outside pointer. The listbox is
  // portaled OUTSIDE the field, so outside-detection checks both roots.
  useEffect(() => {
    if (!open) return;
    const reflow = () => setPos(computePos());
    const onDocPointer = (e: PointerEvent) => {
      const t = e.target as Node;
      if (inputRef.current?.parentElement?.contains(t)) return;
      if (listboxRef.current?.contains(t)) return;
      close();
    };
    window.addEventListener("scroll", reflow, true);
    window.addEventListener("resize", reflow);
    document.addEventListener("pointerdown", onDocPointer);
    return () => {
      window.removeEventListener("scroll", reflow, true);
      window.removeEventListener("resize", reflow);
      document.removeEventListener("pointerdown", onDocPointer);
    };
  }, [open, computePos, close]);

  // Measure a real row once rendered: show 5; beyond 5 cap at 4.5 rows + scroll.
  useEffect(() => {
    if (!open || !listboxRef.current) {
      setListMaxH(null);
      return undefined;
    }
    const first = listboxRef.current.querySelector("li");
    const measured = first instanceof HTMLElement ? first.offsetHeight : 0;
    // Fall back to the nominal row height when the row measures 0 — a top-layer popover
    // (inside a <dialog>) is not laid out at measure time, so offsetHeight is 0, and
    // `0 * 4.5` would collapse a >5-option list's max-height to ~0: it opens INVISIBLY on
    // click (the click-to-open canon breaks for long lists like the 60 regions). John,
    // 2026-07-12. Belt: re-measure after a frame once the popover has painted.
    const rowH = measured > 0 ? measured : ROW_FALLBACK;
    setListMaxH(filtered.length > 5 ? Math.round(rowH * 4.5) : null);
    if (measured === 0 && typeof requestAnimationFrame === "function") {
      const id = requestAnimationFrame(() => {
        const li = listboxRef.current?.querySelector("li");
        const h = li instanceof HTMLElement ? li.offsetHeight : 0;
        if (h > 0) setListMaxH(filtered.length > 5 ? Math.round(h * 4.5) : null);
      });
      return () => cancelAnimationFrame(id);
    }
    // Every path returns (BACKLOG-0527): a consumer that compiles this source with
    // noImplicitReturns, as Curation does, refuses an effect that falls off the end.
    return undefined;
  }, [open, filtered.length]);

  // Promote the popup to the TOP LAYER via the Popover API so it renders above —
  // and stays interactive within — a modal <dialog> (the SidePanel): a plain body
  // portal sits UNDER a modal dialog's top layer and is made inert by it, so the
  // list was invisible/dead inside the panel. The top layer also escapes any
  // ancestor overflow/transform, so positioning (fixed, viewport coords) holds.
  useEffect(() => {
    const ul = listboxRef.current;
    if (!ul || typeof ul.showPopover !== "function") return;
    if (open && pos && !ul.matches(":popover-open")) {
      try {
        ul.showPopover();
      } catch {
        // already shown, or unsupported — the portal still renders it inline
      }
    }
  }, [open, pos]);

  // Keep the active option scrolled into view as the highlight moves.
  useEffect(() => {
    if (!open) return;
    listboxRef.current
      ?.querySelector(`#${CSS.escape(`${fieldId}-opt-${activeIndex}`)}`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, open, fieldId]);

  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        if (!open) return openList();
        setActiveIndex((i) => nextEnabled(Math.min(i + 1, filtered.length - 1), 1));
        break;
      case "ArrowUp":
        e.preventDefault();
        if (!open) return openList();
        setActiveIndex((i) => nextEnabled(Math.max(i - 1, 0), -1));
        break;
      case "Home":
        if (open) {
          e.preventDefault();
          setActiveIndex(nextEnabled(0, 1));
        }
        break;
      case "End":
        if (open) {
          e.preventDefault();
          setActiveIndex(nextEnabled(filtered.length - 1, -1));
        }
        break;
      case "Enter":
        if (open) {
          e.preventDefault();
          choose(filtered[activeIndex]);
        }
        break;
      case "Escape":
        if (open) {
          e.preventDefault();
          close();
        }
        break;
      case "Tab":
        if (open) close();
        break;
    }
  };

  // Portal into the nearest <dialog> if we're inside one (fallback document.body).
  // A modal dialog makes everything OUTSIDE it inert; a popup portaled to body —
  // even as a top-layer popover that paints above — sits outside the dialog's
  // interactive scope, so it was visible but unclickable. Rendering it inside the
  // dialog keeps it interactive; the popover top layer still escapes the dialog's
  // overflow/transform, and a top-layer element is positioned against the viewport
  // regardless of the (transformed) dialog ancestor.
  const portalRoot =
    typeof document === "undefined"
      ? null
      : ((inputRef.current?.closest("dialog") as HTMLElement | null) ?? document.body);

  const popup =
    open && pos && portalRoot
      ? createPortal(
          <ul
            id={listboxId}
            role="listbox"
            ref={listboxRef}
            popover="manual"
            className={`${styles.listbox} ${pos.top !== undefined ? styles.below : styles.above}`}
            style={{
              position: "fixed",
              left: pos.left,
              width: pos.width,
              top: pos.top,
              bottom: pos.bottom,
              maxHeight: listMaxH ?? undefined,
              // The menu wears its trigger's size (see PopupPos.fontSize). The rows
              // `font-size: inherit` off this, so trigger and menu can never disagree.
              fontSize: pos.fontSize,
            }}
          >
            {filtered.length === 0 ? (
              <li className={styles.empty} role="presentation">
                No matches
              </li>
            ) : (
              filtered.map((opt, i) => {
                const isSelected = opt.value === currentValue;
                const isActive = i === activeIndex;
                return (
                  <li
                    key={opt.value || "__none__"}
                    id={optionId(i)}
                    role="option"
                    aria-selected={isSelected}
                    // aria-disabled, NOT removal from the list: a screen-reader user hears
                    // the option and its unavailability, the same information a sighted
                    // user gets from the grey row and its hint.
                    aria-disabled={opt.disabled || undefined}
                    className={`${styles.option}${isActive ? ` ${styles.active}` : ""}${
                      opt.disabled ? ` ${styles.disabledOption}` : ""
                    }`}
                    // mousedown.preventDefault keeps focus on the input (so the
                    // field doesn't blur-close before the click lands); selection
                    // happens on CLICK so mouse/touch/AT users all select as
                    // expected — not only via Enter (PQ-10 pointer parity).
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => choose(opt)}
                    // A disabled row does not take the highlight on hover either — the
                    // highlight means "Enter acts on this", and it must not lie.
                    onPointerEnter={() => !opt.disabled && setActiveIndex(i)}
                  >
                    <span className={styles.check} aria-hidden="true">
                      {isSelected ? (
                        <svg viewBox="0 0 16 16" width="13" height="13">
                          <path
                            d="M13 4.5 6.5 12 3 8.2"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2.2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      ) : null}
                    </span>
                    <span className={styles.optionLabel}>{opt.label}</span>
                    {opt.hint ? (
                      // What the caller needs said about this row, at the point of the choice —
                      // so the user never has to guess or go hunting for it (PQ-5). It was
                      // gated on `disabled` (a hint could only ever explain why a row was
                      // unpickable); it now renders whenever one is supplied, because a row can
                      // be perfectly pickable and still carry a fact worth knowing — an email
                      // provider that is selectable but still "needs a key" (John, 2026-08-04).
                      <span className={styles.optionHint}>{opt.hint}</span>
                    ) : null}
                  </li>
                );
              })
            )}
          </ul>,
          portalRoot,
        )
      : null;

  return (
    <div className={`${isCell ? styles.cell : styles.field}${className ? ` ${className}` : ""}`}>
      {isCell ? null : hideLabel ? (
        <span className={styles.srOnly}>
          <Label htmlFor={fieldId} required={required}>
            {label}
          </Label>
        </span>
      ) : (
        <Label htmlFor={fieldId} required={required}>
          {label}
        </Label>
      )}
      <div className={styles.control}>
        <input
          ref={inputRef}
          id={fieldId}
          type="text"
          role="combobox"
          autoComplete="off"
          disabled={disabled}
          aria-expanded={disabled ? undefined : open}
          aria-controls={listboxId}
          aria-activedescendant={open && filtered.length ? optionId(activeIndex) : undefined}
          aria-autocomplete="list"
          aria-label={isCell ? label : undefined}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          className={`${styles.input}${disabled ? ` ${styles.inputDisabled}` : ""}${
            open && pos ? (pos.top !== undefined ? ` ${styles.inputOpenDown}` : ` ${styles.inputOpenUp}`) : ""
          }`}
          value={open ? query : displayLabel}
          placeholder={open ? displayLabel || placeholder || "Type to filter…" : (placeholder ?? "")}
          required={required && !currentValue ? true : undefined}
          onChange={(e) => {
            if (!open) openList();
            setQuery(e.currentTarget.value);
            setActiveIndex(0);
          }}
          onMouseDown={() => {
            // A click on the closed field opens the full list, showing options BEFORE
            // any typing — in BOTH modes (John, 2026-07-09): a dropdown arrow must open
            // on click, never sit empty waiting for a keystroke. Typing still filters.
            // No preventDefault (the input must still take focus; keyboard nav needs it).
            if (!open) openList();
          }}
          onFocus={(e) => {
            // autocomplete: select the shown label on focus so the first keystroke
            // REPLACES a prior selection (the field doesn't open-and-clear on click
            // the way select mode does), keeping the type-to-filter query clean.
            if (isAutocomplete && !open) e.currentTarget.select();
          }}
          onKeyDown={onKeyDown}
        />
        {/* Chevron on EVERY interactive field — both modes open on click now (John,
            2026-07-09), so the arrow honestly promises the click-to-open it has. A
            disabled field opens nothing, so it shows no chevron (D-01). Wrap, don't
            class the Pointer directly: it rotates via its OWN transform, so the
            positioning transform must live on a parent or it clobbers the rotation. */}
        {disabled ? null : (
          <span className={styles.chevron} aria-hidden="true">
            <Pointer direction={open ? "up" : "down"} />
          </span>
        )}
      </div>
      {/* Carries the value for a plain <Form> POST; ignored by the JSON engine. A cell is
          never posted. */}
      {isCell ? null : <input type="hidden" name={name ?? id} value={currentValue} />}
      {popup}
      {isCell ? null : <FieldError id={errorId} message={error} />}
    </div>
  );
}
