import { useEffect, useRef } from "react";

import { LinkField } from "./LinkField";

// SelectionBubble (AC-5) — the inline vocabulary, in full. Select text and it appears at
// the selection with FOUR controls: Bold · Italic · Link · Cite (Cite joined 2026-07-02,
// Italic 2026-08-01 — both because the gesture belongs where the words are). Cite is
// omitted when the page has no citations to reference. It dismisses on deselect and on Esc.
// In a table cell a fifth joins after Italic: Label (BACKLOG-0376, the cell-only mark), which
// is the most a bubble ever shows (PQ-27).
//
// Bold toggles semantic `strong`; Italic toggles semantic `em`; Link opens the single
// inline field (LinkField) IN PLACE of the buttons — same bubble, never a second popover.
// A run can be bold, italic AND linked in any combination (link is href, not a mark), so
// every control is an independent toggle, not a single-choice.
//
// Italic sits SECOND, beside Bold, because the two are the same kind of thing — a weight
// on the words — and a reader scanning the bubble should meet them as a pair. Link and
// Cite, which both attach a destination, follow.
//
// Pointer parity (PQ-10): every control is a real button — clicking Bold toggles,
// clicking Link opens the field; onMouseDown→preventDefault keeps the text
// selection alive while the bubble is operated by mouse (the caret never leaves the
// run the bubble acts on). Keyboard parity (AC-7) lives in the editor (⌘B/⌘K); the
// buttons are still tab-reachable for pointer-free button operation.

interface SelectionBubbleProps {
  /** Viewport rect of the current selection — drives where the bubble docks. */
  rect: DOMRect;
  /** Whether the selected range is entirely bold (drives Bold's pressed state). */
  bold: boolean;
  /** Whether the selected range is entirely italic (drives Italic's pressed state). */
  italic: boolean;
  /** The href if the range is uniformly linked, else null (pre-fills the field). */
  href: string | null;
  /** True when the link field is open (Link pressed / ⌘K) — shows the field. */
  linkOpen: boolean;
  onToggleBold: () => void;
  onToggleItalic: () => void;
  /** BACKLOG-0376 — a table cell only: whether the range is entirely a label, and its toggle.
   *  Absent everywhere else, so the bubble a paragraph shows is unchanged. */
  label?: boolean;
  onToggleLabel?: () => void;
  onOpenLink: () => void;
  onCommitLink: (href: string | null) => void;
  onCancelLink: () => void;
  // BLOCKS-10 (John, 2026-07-02): Cite joins Bold · Link as the THIRD control. The page's
  // citations to reference (in order → the [n]); when empty the Cite button is omitted.
  citations: { cid: string; title: string }[];
  /** True when the citation picker is open (Cite pressed) — shows the picker in place. */
  citeOpen: boolean;
  onOpenCite: () => void;
  onPickCite: (cid: string) => void;
  onCancelCite: () => void;
}

export function SelectionBubble({
  rect,
  bold,
  italic,
  href,
  linkOpen,
  onToggleBold,
  onToggleItalic,
  label = false,
  onToggleLabel,
  onOpenLink,
  onCommitLink,
  onCancelLink,
  citations,
  citeOpen,
  onOpenCite,
  onPickCite,
  onCancelCite,
}: SelectionBubbleProps) {
  const ref = useRef<HTMLDivElement>(null);

  // Dock the bubble centred just above the selection, in viewport coordinates
  // (position: fixed). Clamp horizontally so it never runs off-screen. Measured on
  // mount/rect-change — the bubble follows the selection, it isn't a pinned ribbon
  // (PQ-9: controls at the work, not above the page).
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth;
    const margin = 8;
    let left = rect.left + rect.width / 2 - w / 2;
    left = Math.max(margin, Math.min(left, window.innerWidth - w - margin));
    const top = Math.max(margin, rect.top - el.offsetHeight - 8);
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  }, [rect, linkOpen, citeOpen]);

  return (
    <div
      ref={ref}
      className="tlr-sec-bubble"
      role="toolbar"
      aria-label="Text formatting"
      // The whole bubble preserves the selection on mousedown so a click on its
      // chrome (not its field) never collapses the range it acts on.
      onMouseDown={(e) => {
        if (!linkOpen) e.preventDefault();
      }}
    >
      {linkOpen ? (
        // Link mode: the single field REPLACES the buttons in the same bubble.
        <LinkField initial={href ?? ""} onCommit={onCommitLink} onCancel={onCancelLink} />
      ) : citeOpen ? (
        // Cite mode (BLOCKS-10): the citation picker REPLACES the buttons in the same
        // bubble — light-on-dark, like the rest of the tool. Picking one splices a `[n]`
        // atom after the selection. Escape cancels.
        <div
          className="tlr-sec-bubble-cite"
          role="menu"
          aria-label="Insert a citation"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              onCancelCite();
            }
          }}
        >
          {citations.map((c, i) => (
            <button
              key={c.cid}
              type="button"
              role="menuitem"
              className="tlr-sec-bubble-cite-item"
              autoFocus={i === 0}
              onClick={() => onPickCite(c.cid)}
            >
              <span className="tlr-sec-bubble-cite-num">[{i + 1}]</span>
              <span className="tlr-sec-bubble-cite-title">{c.title || c.cid}</span>
            </button>
          ))}
        </div>
      ) : (
        <>
          <button
            type="button"
            className="tlr-sec-bubble-btn"
            aria-pressed={bold}
            data-pressed={bold || undefined}
            onClick={onToggleBold}
          >
            <strong>B</strong>
            <span className="tlr-visually-hidden">Bold</span>
          </button>
          <button
            type="button"
            className="tlr-sec-bubble-btn"
            aria-pressed={italic}
            data-pressed={italic || undefined}
            onClick={onToggleItalic}
          >
            {/* The glyph is drawn with <em>, the same element the mark emits — the control
                shows what it produces. The visible "I" is decorative, so the accessible
                name comes from the hidden label, exactly as Bold does. */}
            <em>I</em>
            <span className="tlr-visually-hidden">Italic</span>
          </button>
          {onToggleLabel ? (
            // BACKLOG-0376 — Label sits with Bold and Italic: it is the third way to set the
            // words themselves (a terse category term on its own line), before the two controls
            // that attach a destination. A word, not a glyph: there is no letterform for it.
            <button
              type="button"
              className="tlr-sec-bubble-btn"
              aria-pressed={label}
              data-pressed={label || undefined}
              onClick={onToggleLabel}
            >
              Label
            </button>
          ) : null}
          <button
            type="button"
            className="tlr-sec-bubble-btn"
            aria-pressed={href != null}
            data-pressed={href != null || undefined}
            onClick={onOpenLink}
          >
            Link
          </button>
          {citations.length > 0 ? (
            <button
              type="button"
              className="tlr-sec-bubble-btn"
              aria-haspopup="menu"
              aria-expanded={citeOpen}
              onClick={onOpenCite}
            >
              Cite
            </button>
          ) : null}
        </>
      )}
    </div>
  );
}
