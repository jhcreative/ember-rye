import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import styles from "./Popover.module.scss";

// Popover — a small, viewport-aware floating panel anchored to its own trigger button. For
// on-demand detail (an image's name + date, a hint) that must appear near the click WITHOUT
// the author having to scroll or reposition to read it (John, 2026-07-09).
//
// POSITIONING (modelled on Select.tsx): the panel is PORTALED into the nearest <dialog>
// ancestor (else document.body) and promoted to the TOP LAYER via the Popover API
// (popover="manual" + showPopover) so it escapes ancestor overflow/transform (the split panes
// clip) and stays interactive inside a modal dialog. It flips both axes to stay fully visible:
// opens below the trigger unless there's not enough room and more above; aligns to the
// trigger's left unless that overflows, then right-aligns; then clamps to the viewport (8px pad).
//
// MOTION: echoes the SidePanel — opacity + a small translate on $tlr-motion-base, via
// @starting-style (enter) and allow-discrete display/overlay (exit), reduced-motion → snap.
//
// A11y: the trigger is a <button> (Enter/Space toggles, aria-expanded); Escape and outside-
// click close; focus returns to the trigger on close. Non-modal (no focus trap) — a light
// detail popover, not a dialog you work inside.

const PAD = 8; // viewport padding
const OVERLAP = 3; // pull the card a few px OVER the tab so they connect with no gap
const UP_LIFT = 12; // extra lift in the up position so the card clears the "i" (John's tuned value: 17 − 5)
const CLOSE_MS = 200; // = $tlr-motion-base; keep mounted through the exit transition

// useLayoutEffect on the client (measure before paint → no flash), useEffect on the server
// (avoids the SSR warning; the panel never renders server-side anyway).
const useIsoLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

interface Pos {
  top: number;
  left: number;
  side: "above" | "below";
  hAlign: "left" | "right"; // which corner the tab connects at
  tabX: number; // the trigger's centre x WITHIN the panel (where the tab connects)
}

interface PopoverProps {
  /** Accessible name for BOTH the trigger button and the panel. */
  label: string;
  /** What renders inside the trigger button (e.g. an "i" glyph). */
  triggerContent: ReactNode;
  /** Class for the trigger button (the host owns its look). */
  triggerClassName?: string;
  /** The panel content. */
  children: ReactNode;
}

export function Popover({ label, triggerContent, triggerClassName, children }: PopoverProps) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<Pos | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<number | null>(null);

  const computePos = useCallback((): Pos | null => {
    const trigger = triggerRef.current;
    const panel = panelRef.current;
    if (!trigger || !panel || typeof window === "undefined") return null;
    const t = trigger.getBoundingClientRect();
    const p = panel.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pw = p.width;
    const ph = p.height;

    const triggerCenterX = t.left + t.width / 2;

    // VERTICAL: default BELOW the "i" (tab on TOP, card unfolds down-right). Move UP only if
    // below would be clipped by the window and above has more room (John, 2026-07-09).
    const fitsBelow = t.bottom + ph + PAD <= vh;
    const placeBelow = fitsBelow || vh - t.bottom >= t.top;
    // Pull the card OVER the tab by OVERLAP so they connect with no gap; the up position needs
    // an extra UP_LIFT (the geometry isn't symmetric — the "i" is at the top of the footer).
    let top = placeBelow ? t.bottom - OVERLAP : t.top - ph + OVERLAP - UP_LIFT;
    top = Math.max(PAD, Math.min(top, vh - ph - PAD));

    // HORIZONTAL: default LEFT-aligned (card's left ≈ trigger's left → the "i" is the top-LEFT
    // tab). Move LEFT (right-align to the trigger) only if the right edge would be clipped.
    const fitsRight = t.left + pw + PAD <= vw;
    let left = fitsRight ? t.left : t.right - pw;
    left = Math.max(PAD, Math.min(left, vw - pw - PAD));

    const tabX = Math.max(0, Math.min(triggerCenterX - left, pw));
    return {
      top,
      left,
      side: placeBelow ? "below" : "above",
      hAlign: fitsRight ? "left" : "right",
      tabX,
    };
  }, []);

  const requestClose = useCallback(() => {
    const panel = panelRef.current;
    triggerRef.current?.focus();
    if (panel && typeof panel.hidePopover === "function" && panel.matches(":popover-open")) {
      try {
        panel.hidePopover(); // triggers the exit transition (allow-discrete keeps it painted)
      } catch {
        /* unsupported — fall through to the immediate unmount */
      }
      if (closeTimer.current) window.clearTimeout(closeTimer.current);
      closeTimer.current = window.setTimeout(() => setOpen(false), CLOSE_MS);
    } else {
      setOpen(false);
    }
  }, []);

  // Show in the top layer + measure + position, all BEFORE paint (no flash, correct enter anim).
  useIsoLayoutEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    if (!panel) return;
    if (typeof panel.showPopover === "function" && !panel.matches(":popover-open")) {
      try {
        panel.showPopover();
      } catch {
        /* already shown / unsupported */
      }
    }
    setPos(computePos());
  }, [open, computePos]);

  // Reposition on scroll/resize; close on Escape or an outside pointer.
  useEffect(() => {
    if (!open) return;
    const reflow = () => setPos(computePos());
    const onDocPointer = (e: PointerEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target)) return;
      if (panelRef.current?.contains(target)) return;
      requestClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") requestClose();
    };
    window.addEventListener("scroll", reflow, true);
    window.addEventListener("resize", reflow);
    document.addEventListener("pointerdown", onDocPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("scroll", reflow, true);
      window.removeEventListener("resize", reflow);
      document.removeEventListener("pointerdown", onDocPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, computePos, requestClose]);

  useEffect(() => () => {
    if (closeTimer.current) window.clearTimeout(closeTimer.current);
  }, []);

  const portalRoot =
    typeof document === "undefined"
      ? null
      : ((triggerRef.current?.closest("dialog") as HTMLElement | null) ?? document.body);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={triggerClassName}
        data-side={pos?.side}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => (open ? requestClose() : setOpen(true))}
      >
        {triggerContent}
      </button>
      {open && portalRoot
        ? createPortal(
            <div
              ref={panelRef}
              /* `popover` is the native Popover API attribute. React 19 passes unknown
                 attributes through, so this reaches the DOM as written. (This line carried an
                 `eslint-disable` for `react/no-unknown-property` — a rule from
                 `eslint-plugin-react`, which this tree has never had. BACKLOG-0026 turned
                 linting on with hook rules only, so the directive named a rule that does not
                 exist and became an error. Kept as prose: the reason was always the point.) */
              popover="manual"
              role="dialog"
              aria-label={label}
              className={styles.panel}
              data-side={pos?.side}
              data-halign={pos?.hAlign}
              style={
                {
                  position: "fixed",
                  top: pos?.top ?? 0,
                  left: pos?.left ?? 0,
                  visibility: pos ? "visible" : "hidden",
                  "--tab-x": `${pos?.tabX ?? 0}px`,
                } as CSSProperties
              }
            >
              {children}
            </div>,
            portalRoot,
          )
        : null}
    </>
  );
}
