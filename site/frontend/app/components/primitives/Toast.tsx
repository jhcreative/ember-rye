import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import styles from "./Toast.module.scss";

// Toast — the transient, corner-docked status surface (D-04, John's decided shape). It
// is NON-blocking (no backdrop), auto-dismisses, and serves three jobs: (1) an Undo-Last
// `[Undo]` action, (2) "Saved" confirmations, (3) general status messages. It is the
// evolution of SaveStatus (PQ-14) — same transient contract: a toast only exists while
// there is something to say and then it fades; nothing sits on screen at rest (PP-8 /
// PQ-14, never regress that). Announced through ONE persistent polite live region so a
// screen reader reads each new toast without a focus steal.
//
// Usage: host <ToastProvider> once high in the tree; call `const toast = useToast()` and
// `toast({ message, action })` from anywhere beneath it — mirrors useImagePicker().

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastOptions {
  message: ReactNode;
  tone?: "info" | "success" | "error";
  /** A single inline action, e.g. Undo-Last. */
  action?: ToastAction;
  /** Auto-dismiss after this many ms (John: 5s for everything). */
  durationMs?: number;
  /** When set, a new toast with the same key REPLACES any showing toast that carries it
   *  (and resets its timer) — so rapid autosaves refresh one save-card in place rather than
   *  stacking a tower. Toasts without a key never coalesce. */
  dedupeKey?: string;
}

interface ToastRecord extends ToastOptions {
  id: number;
}

type PushToast = (opts: ToastOptions) => void;

const ToastContext = createContext<PushToast | null>(null);

// Is a modal dialog in the top layer right now? `:modal` is the precise question — it
// matches ONLY dialogs opened with showModal(), which is what SidePanel and ConfirmModal
// use. `dialog[open]` would be wrong: it also matches a non-modal `show()` dialog (a
// Popover), which does not own the screen and must not silence anything.
// Wrapped because an engine without `:modal` throws a SyntaxError on the selector rather
// than returning null; there the honest fallback is "no modal", i.e. behave as before.
function isModalOpen(): boolean {
  if (typeof document === "undefined") return false;
  try {
    return document.querySelector("dialog:modal") !== null;
  } catch {
    return false;
  }
}

export function useToast(): PushToast {
  const push = useContext(ToastContext);
  if (!push) throw new Error("useToast must be used within a <ToastProvider>.");
  return push;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastRecord[]>([]);
  const idRef = useRef(0);

  const dismiss = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const push = useCallback<PushToast>((opts) => {
    // A modal panel owns the screen AND carries its own commit control ("Done"/"Save"), so
    // a "Saved" card floating behind it reads as a second, competing save moment — the
    // author cannot tell whether the panel's button still has work to do (John, 2026-08-11).
    // Suppressed rather than queued: replaying it on close would move the confusion, not
    // remove it, and the panel already states how its changes persist.
    //
    // ERRORS ARE NEVER SUPPRESSED. A failed save must stay loud; hiding one behind a panel
    // is exactly how a lost edit comes to look like a saved one (PQ-5).
    if (opts.tone !== "error" && isModalOpen()) return;
    const id = (idRef.current += 1);
    setToasts((prev) => {
      // Coalesce: a keyed toast replaces any showing toast with the same key (the new one
      // re-mounts, so its 5s timer restarts).
      const kept = opts.dedupeKey
        ? prev.filter((t) => t.dedupeKey !== opts.dedupeKey)
        : prev;
      return [...kept, { ...opts, id }];
    });
  }, []);

  // The viewport is PORTALED to <body> so its position:fixed is always relative to the
  // viewport — never trapped inline by an editor ancestor's overflow/scroll frame (the bug:
  // the toast rendered in the DOM flow, not floating). One persistent polite live region;
  // empty at rest, so it costs nothing when there is nothing to say (PQ-14).
  // HYDRATE-01: gate the portal on MOUNT, not on `typeof document`. A
  // `typeof document === "undefined"` branch renders null on the server but the portal on
  // the client's FIRST (hydration) render — injecting a <div> into <body> that is not in
  // the server HTML. That is a structural hydration mismatch, and it made React discard
  // the server markup and regenerate the whole tree on EVERY page (React's own error text
  // names this pattern first: "A server/client branch `if (typeof window !== 'undefined')`").
  // `mounted` is false during hydration on both sides, so the trees agree; the effect then
  // flips it and the viewport appears. Behaviour is unchanged — the region is empty at rest
  // anyway (PQ-14), so there is nothing to show before mount.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const viewport =
    !mounted || typeof document === "undefined"
      ? null
      : createPortal(
          <div
            className={styles.viewport}
            role="region"
            aria-label="Notifications"
            aria-live="polite"
          >
            {toasts.map((t) => (
              <ToastItem key={t.id} toast={t} onDismiss={() => dismiss(t.id)} />
            ))}
          </div>,
          document.body,
        );

  return (
    <ToastContext.Provider value={push}>
      {children}
      {viewport}
    </ToastContext.Provider>
  );
}

function ToastItem({
  toast,
  onDismiss,
}: {
  toast: ToastRecord;
  onDismiss: () => void;
}) {
  const duration = toast.durationMs ?? 5000; // John: an unclicked toast dismisses itself at 5s
  useEffect(() => {
    const timer = setTimeout(onDismiss, duration);
    return () => clearTimeout(timer);
  }, [duration, onDismiss]);

  const tone = toast.tone ?? "info";
  // Leading status glyph (John, 2026-07-20): a green check on success, a red exclamation on
  // error. Both inherit the tone colour (scss). Info carries no glyph. Stroke-drawn to match
  // the × close mark's weight.
  const icon =
    tone === "success" ? (
      <svg
        className={styles.icon}
        viewBox="0 0 16 16"
        width="15"
        height="15"
        aria-hidden="true"
        focusable="false"
      >
        <path
          d="M3.5 8.5 L6.5 11.5 L12.5 4.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    ) : tone === "error" ? (
      <svg
        className={styles.icon}
        viewBox="0 0 16 16"
        width="15"
        height="15"
        aria-hidden="true"
        focusable="false"
      >
        <path
          d="M8 3.4 L8 9.4"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
        />
        <circle cx="8" cy="12.4" r="1.05" fill="currentColor" />
      </svg>
    ) : null;

  return (
    // A click ANYWHERE on the card dismisses it (John). The inner buttons stopPropagation so
    // Undo runs its action first; both routes end in dismiss.
    <div className={styles.toast} data-tone={tone} onClick={onDismiss}>
      {icon}
      <span className={styles.message}>{toast.message}</span>
      {toast.action ? (
        <button
          type="button"
          className={styles.action}
          onClick={(e) => {
            e.stopPropagation();
            toast.action?.onClick(); // no confirm — the click IS the undo
            onDismiss();
          }}
        >
          {toast.action.label}
        </button>
      ) : null}
      <button
        type="button"
        className={styles.close}
        aria-label="Dismiss notification"
        onClick={(e) => {
          e.stopPropagation();
          onDismiss();
        }}
      >
        <svg
          viewBox="0 0 16 16"
          width="14"
          height="14"
          aria-hidden="true"
          focusable="false"
        >
          <path
            d="M4 4 L12 12 M12 4 L4 12"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>
      </button>
    </div>
  );
}
