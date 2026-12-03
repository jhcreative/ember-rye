import { useEffect, useId, useRef, type ReactNode } from "react";

import { Button } from "./Button";
import styles from "./ConfirmModal.module.scss";

// ConfirmModal — a centred, blocking confirmation dialog on the native <dialog>
// (showModal): the platform gives the focus trap, Escape-to-close, inert background,
// and top-layer stacking for free — the same honest dialog semantics as SidePanel
// (PQ-6), reused here for a DECISION rather than a form. Replaces the browser's native
// confirm() so delete prompts are branded, accessible, and consistent (D-04).
//
// The HOST owns `open`. Escape + backdrop click = CANCEL; the Confirm button = CONFIRM
// — and the two are DISTINCT (a confirm never also reads as a cancel). Fades + rises in;
// snaps under reduced-motion.
interface ConfirmModalProps {
  open: boolean;
  title: string;
  /** The specific thing being confirmed (e.g. the page title) — the dialog's body. */
  message?: ReactNode;
  confirmLabel?: string; // default "Confirm"
  cancelLabel?: string; // default "Cancel"
  /** A destructive action (delete): the confirm button reads danger-toned. */
  destructive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmModal({
  open,
  title,
  message,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  destructive,
  onConfirm,
  onCancel,
}: ConfirmModalProps) {
  const ref = useRef<HTMLDialogElement>(null);
  // Set the instant a confirm fires so the ensuing native `close` event is NOT also
  // read as a cancel (confirm closes via the host flipping `open`, which calls close()).
  const confirmedRef = useRef(false);
  const titleId = useId();
  const bodyId = useId();

  // Mirror the host's `open` onto the real dialog — showModal()/close() are the only
  // ways into/out of the top layer; the .open guards keep the calls idempotent.
  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (open && !dlg.open) dlg.showModal();
    else if (!open && dlg.open) dlg.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      className={styles.modal}
      aria-labelledby={titleId}
      aria-describedby={message ? bodyId : undefined}
      onClose={() => {
        // Every dismissal route (Escape, backdrop, programmatic) converges here. A
        // confirm set the flag → swallow this one; every other route is a cancel.
        if (confirmedRef.current) {
          confirmedRef.current = false;
          return;
        }
        onCancel();
      }}
      onClick={(e) => {
        // A click on the <dialog> itself is the backdrop (content lives in .inner) →
        // close through the native path, which the onClose handler reads as cancel.
        if (e.target === ref.current) ref.current?.close();
      }}
    >
      <div className={styles.inner}>
        <h2 id={titleId} className={styles.title}>
          {title}
        </h2>
        {message ? (
          <div id={bodyId} className={styles.body}>
            {message}
          </div>
        ) : null}
        {/* Actions live bottom-right — the one deliberate departure from flow-start
            (a dialog's commit sits bottom-right by strong convention). Cancel first,
            then the toned Confirm. */}
        <div className={styles.actions}>
          <Button variant="text" onClick={() => ref.current?.close()}>
            {cancelLabel}
          </Button>
          <Button
            variant="solid"
            tone={destructive ? "danger" : "default"}
            onClick={() => {
              confirmedRef.current = true;
              onConfirm();
            }}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </dialog>
  );
}
