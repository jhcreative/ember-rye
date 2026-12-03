import { useEffect, useId, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from "react";

import { Button } from "./Button";
import styles from "./SidePanel.module.scss";

// SidePanel — a right-docked modal drawer for add/edit forms that pair with the
// Table primitive. Built on the native <dialog> element (showModal): the platform
// gives us the focus trap, Escape-to-close, inert/blocked background, and top-layer
// stacking for free — no focus-trap dependency, honest dialog semantics (PQ-6).
//
// The HOST owns open state. Every dismissal route — Escape, backdrop click, the
// close button — converges on the dialog's native `close` event, which fires
// onClose exactly once so the host's boolean stays in sync. Slide-in is transform-
// only with @starting-style (compositor-friendly) and snaps under reduced-motion.
//
// Intended pairing: a Table's standardized add control (`addLabel`/`onAdd`) opens it
// for "Add", and a row's `onRowActivate` / "Edit" action opens it for "Edit"; the
// children are Form-primitive fields. (For Pages, ONLY "Add" uses it — Edit is its own
// full route; see editor.pages.tsx. `toolbarAction` remains a rarely-used escape hatch.)
interface SidePanelProps {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  /** Optional content rendered in the header row, to the RIGHT of the title — e.g. an
   *  in-panel tablist. When present the header carries the edge-to-edge baseline border
   *  and its content bottom-aligns, so a tablist sits ON the baseline exactly like the
   *  main editor tab bar (the active tab connecting down into the body). */
  headerExtra?: ReactNode;
  /** Optional PINNED bar between the header and the scrolling body — the controls that
   *  must stay reachable however far the content scrolls (the ImagePicker's search field
   *  plus its Select/Cancel pair). A flex SIBLING of the scroll box, not a `position:
   *  sticky` child of it: see `.toolbar` in the stylesheet for why that distinction is
   *  the whole feature. */
  toolbar?: ReactNode;
  /** Optional content rendered BEFORE the title, inline on the same line (e.g. the site's
   *  own logo mark ahead of a provider's name — MOD-11, 2026-08-19). Distinct from
   *  `headerExtra`, which flows to the title's right; this flows to its left. */
  titleIcon?: ReactNode;
  /** A touch wider for breathing room (e.g. the ImagePicker's thumbnail grid). */
  wide?: boolean;
  /** Extra wide — a multi-column workspace (e.g. the Providers edit form). Takes
   *  precedence over `wide`. */
  xwide?: boolean;
  /** Title casing. Default `capitalize` (panel-header convention, John 2026-07-01); pass
   *  `none` for a sentence-style title where small words must stay lowercase — e.g.
   *  "Image or Gallery" (capitalize would render "Image Or Gallery"). */
  titleTransform?: "capitalize" | "none";
  /** Exact panel width in px, overriding the 440px default (and `wide`/`xwide`) via the
   *  `--tlr-panel-width` custom property — for a caller with a specific width need that
   *  doesn't match either named step (e.g. Providers' "10% wider": 484px). */
  panelWidthPx?: number;
  /** A panel whose content steps (the add panel's root list → its "which one?" pick) passes
   *  the step here. The body scrolls back to its top on each change and on each open: the
   *  scroll belongs to the content it was made in, and a short step that inherits a long
   *  list's scroll opens above the fold, its Back and its choices out of sight (BACKLOG-0405,
   *  John 2026-10-09: "blank white"). Omitted, the body keeps its scroll as before. */
  scrollKey?: string;
}

export function SidePanel({
  open,
  onClose,
  title,
  children,
  headerExtra,
  toolbar,
  titleIcon,
  wide,
  xwide,
  titleTransform = "capitalize",
  panelWidthPx,
  scrollKey,
}: SidePanelProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const titleId = useId();

  // Mirror the host's `open` onto the real dialog. showModal()/close() are the only
  // ways into/out of the top layer; the .open guards keep the calls idempotent.
  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (open && !dlg.open) dlg.showModal();
    else if (!open && dlg.open) dlg.close();
  }, [open]);

  // Before paint, so the step never shows a frame at the old scroll.
  useLayoutEffect(() => {
    if (scrollKey !== undefined && open && bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [scrollKey, open]);

  return (
    <dialog
      ref={ref}
      className={[
        styles.panel,
        xwide ? styles.xwide : wide ? styles.wide : null,
        headerExtra ? styles.tabbed : null,
        toolbar ? styles.withToolbar : null,
      ]
        .filter(Boolean)
        .join(" ")}
      aria-labelledby={titleId}
      style={panelWidthPx ? ({ "--tlr-panel-width": `${panelWidthPx}px` } as CSSProperties) : undefined}
      onClose={onClose}
      onClick={(e) => {
        // A click landing on the <dialog> itself is the backdrop (content lives in
        // .inner, which never matches) → close through the native path.
        if (e.target === ref.current) ref.current?.close();
      }}
    >
      <div className={styles.inner}>
        <header className={headerExtra ? `${styles.header} ${styles.headerTabbed}` : styles.header}>
          <div className={styles.titleGroup}>
            {titleIcon ? (
              <span className={styles.titleIcon} aria-hidden="true">
                {titleIcon}
              </span>
            ) : null}
            <h2 id={titleId} className={styles.title} style={{ textTransform: titleTransform }}>
              {title}
            </h2>
          </div>
          {headerExtra ? <div className={styles.headerExtra}>{headerExtra}</div> : null}
          <Button
            variant="icon"
            label="Close panel"
            onClick={() => ref.current?.close()}
            icon={
              <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
                <path
                  d="M4 4 L12 12 M12 4 L4 12"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                />
              </svg>
            }
          />
        </header>
        {toolbar ? <div className={styles.toolbar}>{toolbar}</div> : null}
        <div ref={bodyRef} className={styles.body}>
          {children}
        </div>
      </div>
    </dialog>
  );
}
