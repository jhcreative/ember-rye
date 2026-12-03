import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { Button } from "../../components/primitives/Button";
import styles from "./ProviderAdmin.module.scss";

// The provider form's Save, Cancel and a refused save's message, rendered into the SidePanel's
// pinned toolbar at the top of the panel (ADR-0105 canon rule 4, John 2026-10-01: "same with
// save button - put at top with other controls and keep visible when page scrolls").
//
// The form owns the state Save needs and the panel owns the bar, so the form portals its actions
// into the bar's host element rather than lifting nine fields of state up a level. The toolbar is
// the bar the ImagePicker's committing buttons already use: a sibling of the scroll box, so
// nothing rides through above it (SidePanel.module.scss, `.toolbar`). The message goes with the
// button it answers, so it is in view when the click that caused it was.
//
// Split out of ProviderAdmin.tsx so that file stays at its source-length ceiling (BACKLOG-0233).

/** The panel's toolbar node (pass as SidePanel `toolbar`) and the host element it mounts. */
export function useFormActionsBar(open: boolean): { bar: ReactNode; host: HTMLDivElement | null } {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const bar = open ? <div ref={setHost} className={styles.formActions} /> : undefined;
  return { bar, host: open ? host : null };
}

export function ProviderFormActions({
  host,
  saving,
  isNew,
  canSave,
  error,
  onSave,
  onCancel,
}: {
  host: HTMLElement | null;
  saving: boolean;
  isNew: boolean;
  canSave: boolean;
  error: string | null;
  onSave: () => void;
  onCancel: () => void;
}) {
  if (!host) return null;
  return createPortal(
    <>
      <Button variant="solid" onClick={onSave} disabled={!canSave}>
        {saving ? "Saving…" : isNew ? "Create provider" : "Save changes"}
      </Button>
      <Button variant="text" onClick={onCancel}>
        Cancel
      </Button>
      {error ? (
        <p className={styles.formError} role="alert">
          {error}
        </p>
      ) : null}
    </>,
    host,
  );
}
