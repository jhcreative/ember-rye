import { useId, type ChangeEvent, type KeyboardEvent } from "react";

import { Label } from "./Label";
import { FieldError } from "./FieldError";
import styles from "./TextInput.module.scss";

// TextInput — THE labelled text input. One primitive, two binding modes, ONE look
// (so every form renders identically — no legacy skin, no raw <input>):
//
//   • CONTROLLED (form engine): `value` + `onChange` come from the parent.
//     `<TextInput label="Email" {...form.field("email")} />`. One-way data flow,
//     loop-free by construction (renders the parent's value, emits edits; no
//     effect mirrors it back). The parent owns the state; this is a pure view.
//   • UNCONTROLLED (plain <Form> POST): `defaultValue` + `name`, no onChange.
//     `<TextInput label="Title" name="title" required defaultValue="" />`. The
//     browser owns the value; the surrounding Form submits it by `name`. This is
//     how the create/edit forms bind without controlled-state ceremony.
//
// Native validation attrs (`required`, `pattern`, `title`) pass straight through
// so an uncontrolled form keeps HTML-level constraint validation. `error` +
// `onBlur` stay optional so the control works in either mode.
interface TextInputProps {
  label: string;
  /** Keep the label for assistive tech but hide it visually (e.g. a table row whose
   *  column header already names the field). The <label for> association is preserved. */
  hideLabel?: boolean;
  id?: string; // ties <label for> ↔ <input id>; falls back to `name`, then to a generated id
  name?: string;
  value?: string; // controlled value (paired with onChange)
  defaultValue?: string; // uncontrolled initial value (plain Form POST)
  onChange?: (next: string) => void;
  onBlur?: () => void;
  error?: string; // engine-supplied; shows the field message + sets aria-invalid
  /** `datetime-local` added for ECOM-FRESH-M2e (an event's start/end); `date` for
   *  ECOM-FRESH-M6b (an accepted risk's review date, which is a day and not a moment —
   *  offering a time there would ask for precision the decision does not have). Additive
   *  and non-breaking — the value is passed straight to the input's `type`, and every
   *  existing caller keeps its behaviour. A date field is a general form need, not a
   *  commerce concept, so it belongs on the primitive rather than in a module. */
  // "search" added 2026-09-01 for the media/gallery/feed grid filter boxes (useTextFilter) —
  // same additive, non-breaking reasoning as "date" above: a live filter-as-you-type box is a
  // general form need, and native `type="search"` gets a platform clear-affordance for free.
  type?: "text" | "email" | "url" | "password" | "datetime-local" | "date" | "search";
  autoComplete?: string;
  placeholder?: string;
  required?: boolean;
  pattern?: string;
  title?: string;
  /** Id of an element that DESCRIBES this field — help text, a rules list — announced
   *  after the label. Merged with the error's id rather than replacing it: when a field
   *  both explains itself and is currently wrong, a screen reader needs to hear both, and
   *  `aria-describedby` takes a list precisely so a caller does not have to choose. */
  describedBy?: string;
  /** Key handler on the input — for an "add on Enter" field (the variants editor's value
   *  box) that lives outside any <form>. Additive; the change/blur channels are unchanged. */
  onKeyDown?: (e: KeyboardEvent<HTMLInputElement>) => void;
  /** A live length limit mirroring a backend cap (PR #240 C-5, the Title suffix's 60), so an
   *  over-long value is stopped while typing instead of refused after the autosave. Additive;
   *  the backend stays the authority. */
  maxLength?: number;
}

export function TextInput({
  label,
  hideLabel,
  id,
  name,
  value,
  defaultValue,
  onChange,
  onBlur,
  error,
  type = "text",
  autoComplete,
  placeholder,
  required,
  pattern,
  title,
  describedBy,
  onKeyDown,
  maxLength,
}: TextInputProps) {
  // A stable id ties the label + error to the input. Controlled (engine) use supplies `id`;
  // uncontrolled use falls back to `name` (every Form field has one).
  //
  // AND THERE IS A THIRD CASE, which shipped unlabelled until it was measured on an instance
  // (BACKLOG-0078's insert path, 2026-08-12). A controlled caller with no engine binding
  // passes `label` + `value` + `onChange` and neither `id` nor `name` — the panel fields on
  // the Feed block and the CTA Stay block both do — so `id ?? name` was `undefined`, and
  // `<label for={undefined}>` associates with nothing. The field renders, looks correct, and
  // announces as an unlabelled textbox: WCAG 1.3.1, on a shipped authoring surface.
  //
  // `useId` closes it for every caller at once rather than asking each to remember an id, and
  // it is SSR-stable so the association survives hydration. A primitive whose contract is "THE
  // labelled text input" should not have a way to be used that produces an unlabelled one.
  const fallbackId = useId();
  const inputId = id ?? name ?? fallbackId;
  const errorId = `${inputId}-error`;
  // Order matters to a screen reader: the description explains what is being asked for,
  // the error says what is wrong with the attempt. Explanation first, correction second.
  const describedByIds = [describedBy, error ? errorId : null].filter(Boolean).join(" ");
  // Controlled the moment a `value` is provided; otherwise uncontrolled. Passing
  // both value and defaultValue is the React anti-pattern we avoid here.
  const binding =
    value !== undefined
      ? { value, onChange: (e: ChangeEvent<HTMLInputElement>) => onChange?.(e.currentTarget.value) }
      : { defaultValue };

  return (
    <div className={styles.field}>
      {hideLabel ? (
        <span className={styles.srOnly}>
          <Label htmlFor={inputId} required={required}>
            {label}
          </Label>
        </span>
      ) : (
        <Label htmlFor={inputId} required={required}>
          {label}
        </Label>
      )}
      <input
        id={inputId}
        name={name ?? id}
        type={type}
        className={styles.input}
        placeholder={placeholder}
        autoComplete={autoComplete}
        required={required}
        pattern={pattern}
        title={title}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedByIds || undefined}
        onBlur={onBlur}
        onKeyDown={onKeyDown}
        maxLength={maxLength}
        {...binding}
      />
      <FieldError id={errorId} message={error} />
    </div>
  );
}
