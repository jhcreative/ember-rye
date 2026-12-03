import { useEffect, useId, useRef, useState } from "react";

import { FieldError } from "../primitives";
import { safeInlineHrefClient } from "../../lib/section/href-client";

// LinkField (AC-5/AC-6) — the ONE inline field the selection bubble opens for Link.
// It is the whole link vocabulary: type/paste a URL, Enter commits, Esc cancels,
// and an empty value clears the link (removes the href from the run). There is no
// second field, no "open in new tab", no title — its single-ness is the restraint.
//
// href hygiene AT AUTHORING (AC-6, FORMS-02): the value is validated with the
// shared client mirror (safeInlineHrefClient = core/href.py's safe_inline_href: the href
// allow-list plus one plain mailto: address, BACKLOG-0427 — this field only ever links a
// prose run, so it takes the prose rule; a CTA's field keeps safeHrefClient). An unsafe value is
// NOT silently dropped — it surfaces the verbatim server message in an own-UI
// FieldError under the field, and Enter does not commit while invalid. The author
// learns at the field, instantly, why the link is refused (DOD-5).
//
// FOCUS MANAGEMENT (AC-8): focus moves INTO the input on open; commit/cancel hand
// focus back to the text (the caller restores the line selection). Tab/Shift-Tab
// stay within the field's controls and Esc always returns — focus is never lost.

interface LinkFieldProps {
  /** The href on the selected run if it is uniformly linked, else "" (opens empty
   *  for a fresh link; pre-filled to edit an existing one — AC-5 "reopen to edit"). */
  initial: string;
  /** Commit a valid href (or null to clear the link). The caller applies setLink. */
  onCommit: (href: string | null) => void;
  /** Cancel (Esc / blur away) — no change; the caller restores the text selection. */
  onCancel: () => void;
}

export function LinkField({ initial, onCommit, onCancel }: LinkFieldProps) {
  const [value, setValue] = useState(initial);
  // The error is shown only after a commit attempt — typing an in-progress URL
  // shouldn't flash red on every keystroke (FORMS-02: surface on intent, own-UI).
  const [error, setError] = useState<string | undefined>(undefined);
  const inputRef = useRef<HTMLInputElement>(null);
  const errorId = useId();

  // Focus into the field on open (AC-8 focus-managed). Select the existing value so
  // editing a link replaces it cleanly.
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  function commit() {
    const res = safeInlineHrefClient(value);
    if (!res.ok) {
      // Refused (javascript:/data:/http:/protocol-relative/unknown scheme, or a mailto: that
      // is not one plain address): surface
      // the verbatim message, do NOT commit. The unsafe value never reaches setLink.
      setError(res.message);
      inputRef.current?.focus();
      return;
    }
    // ok: a safe href, or null (empty/blank → clears the link, removes the mark).
    onCommit(res.value);
  }

  return (
    <div
      className="tlr-sec-linkfield"
      // The field sits in the bubble; clicking inside it must not collapse the text
      // selection it acts on (pointer parity — the run stays selected behind it).
      onMouseDown={(e) => e.stopPropagation()}
    >
      <input
        ref={inputRef}
        type="text"
        className="tlr-sec-linkfield-input"
        aria-label="Link URL"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        placeholder="https://…, /page or mailto:…"
        value={value}
        inputMode="url"
        onChange={(e) => {
          setValue(e.currentTarget.value);
          if (error) setError(undefined); // editing clears the stale error
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commit();
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation(); // don't also dismiss the bubble's Esc handler
            onCancel();
          }
          // Tab/Shift-Tab fall through to the natural focus order within the field.
        }}
        // Blurring away from the field without Enter is a cancel (the selection is
        // preserved by the caller) — never a silent commit of an unverified value.
        onBlur={() => onCancel()}
      />
      <FieldError id={errorId} message={error} />
    </div>
  );
}
