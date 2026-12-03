import { plainText } from "../../lib/heading-registry";
import { type SectionBlock } from "../../lib/section/section-model";

// The inline `+` between blocks (and at the ends) — the variant chooser (BLOCKS-05).
// It offers each addable block type (Section · Image); choosing one inserts that
// block at the slot via the SHARED insertBlock op (AC-1: an Image block is added by
// the same arrange gesture as a Section, never authored inside a Section). Quiet at
// rest, projects on hover/focus (PQ-11); every choice is a named, keyboard-operable
// Button (PQ-10 / the axe-net naming discipline).
/** A block's identity for a slot name (BACKLOG-0157): a section's headline text, else its
 *  type and ordinal ("image block 3"). */
export function blockIdentity(block: { type: string }, ordinal: number): string {
  if (block.type === "section") {
    const text = plainText(
      (block as SectionBlock).headline?.inlines as { text: string }[] | undefined,
    ).trim();
    if (text) return text;
  }
  return `${block.type} block ${ordinal}`;
}

export function AddHere({
  at,
  onOpen,
  slot,
}: {
  at: number;
  onOpen: (at: number) => void;
  /** BACKLOG-0157 — what the slot is relative to ("before Our hours", "at end"), so four
   *  "+Panel" controls on one page are four different names to an AT user. */
  slot: string;
}) {
  // The outer add — "open the stitch" (ADR-0030, John 2026-07-03). A centered "New Block"
  // label in the small bold display face, flanked by two short stitch runs (NOT edge-to-edge — the
  // blocks are already full-width boxes, so the thread is a measured run each side). On
  // hover the label grows gently and pushes the stitches aside (the stitch opening); the
  // cursor becomes a pointer. Clicking opens the shared add-panel at this slot. The visible
  // "New Block" text is the button's accessible name (PQ-10) — better than an icon's aria.
  return (
    <div className="tlr-blockstack-add">
      <button
        type="button"
        className="tlr-newblock"
        onClick={() => onOpen(at)}
        aria-label={`+Panel ${slot}`}
      >
        <span className="tlr-newblock-thread tlr-newblock-thread--left" aria-hidden="true" />
        <span className="tlr-newblock-label">+Panel</span>
        <span className="tlr-newblock-thread tlr-newblock-thread--right" aria-hidden="true" />
      </button>
    </div>
  );
}
