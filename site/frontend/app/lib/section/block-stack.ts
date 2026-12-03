// The OUTER block-stack operations — BLOCKS-03 §5 / AC-9, the shared "arranging"
// altitude every block type (Section/Image/Media/Code) sits inside.
//
// This is the pure, in-memory analogue of the pages-table reorder vocabulary
// (lib/page-tree.moveInOrder): a swap-by-index move, an insert-at-index add, and a
// remove-at-index. The pages table reorders by POSTing a slug order to the server;
// the block stack reorders a client-side editing buffer (the page's `blocks[]`),
// committed by the master form's save-on-navigate PUT — so the move is a pure array
// transform here, and the surface stays an honest controller over the model.
//
// Kept separate from React so it is unit-testable without a DOM and so BLOCKS-04/05
// (Image block) reuse the SAME stack ops rather than re-deriving them.

import type { SectionBlock } from "./section-model";
import { emptySection } from "./section-model";

// A block in the outer stack. v1 of THIS story only authors Section blocks, but the
// stack is the shared container for the typed union (Section|Image|Media|Code) — so
// the ops are typed on the common discriminator and never inspect block internals.
// A move/remove must work identically for a block type this story doesn't yet edit.
export interface StackBlock {
  type: string;
}

/** Move the block at `index` one slot up or down. Out-of-range / end-stops no-op
 *  (a first block can't move up, a last can't move down) — same boundary rule the
 *  reorder buttons disable on (mirrors moveInOrder). */
export function moveBlock<T extends StackBlock>(
  blocks: readonly T[],
  index: number,
  direction: "up" | "down",
): T[] {
  const target = direction === "up" ? index - 1 : index + 1;
  if (index < 0 || index >= blocks.length || target < 0 || target >= blocks.length) {
    return blocks.slice();
  }
  const next = blocks.slice();
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

/** Insert `block` at position `at` (the inline `+` between blocks). `at` is clamped
 *  to [0, length] so an `+` at either end is valid; a fresh Section is the default
 *  insert this story offers. */
export function insertBlock<T extends StackBlock>(
  blocks: readonly T[],
  at: number,
  block: T,
): T[] {
  const pos = Math.max(0, Math.min(at, blocks.length));
  return [...blocks.slice(0, pos), block, ...blocks.slice(pos)];
}

/** Remove the block at `index` (the quiet remove). Out-of-range no-ops. */
export function removeBlock<T extends StackBlock>(blocks: readonly T[], index: number): T[] {
  if (index < 0 || index >= blocks.length) return blocks.slice();
  return [...blocks.slice(0, index), ...blocks.slice(index + 1)];
}

/** Replace the block at `index` (how a Section edit re-commits its node tree into
 *  the stack — the surface produces a new SectionBlock, this swaps it in). */
export function replaceBlock<T extends StackBlock>(
  blocks: readonly T[],
  index: number,
  block: T,
): T[] {
  if (index < 0 || index >= blocks.length) return blocks.slice();
  return blocks.map((b, i) => (i === index ? block : b));
}

/**
 * BLOCKS-13 AC-04 — a citations block always occupies the LAST slot in the stack, and
 * nothing else can land after one. There is no reorder gesture that can move it (AC-02
 * removes the up/down arrows for it), so the ONLY way its position could drift is through
 * `insertBlock`'s own target index — the add-panel's `at` is "whichever slot the author
 * clicked +Panel from," which can be anywhere, including before or after an existing
 * citations block.
 *
 * This is a pure clamp on that index, called by the caller of `insertBlock` before it runs:
 *   - inserting a NEW citations block ignores `at` entirely and always targets the end.
 *   - inserting anything else is capped at the existing citations block's index when that block
 *     is the LAST one, so nothing lands past it; a mid-page citations block caps nothing (0446).
 *
 * Workbench-UI enforcement only (AC-05, confirmed with John) — the block-move API itself
 * gets no server-side guard this pass; a direct API call could still reorder one.
 */
export function pinnedInsertIndex<T extends StackBlock>(
  blocks: readonly T[],
  at: number,
  blockType: string,
): number {
  if (blockType === "citations") return blocks.length;
  // BACKLOG-0446 AC-1: the cap is for a citations block that IS last. One an author placed
  // mid-page (the RSB home page's "Sources", under the reviews it cites) caps nothing: capping at
  // it moved every insert below it up to it, silently, three to six blocks above the click.
  const citationsIndex = blocks.findIndex((b) => b.type === "citations");
  const pinnedLast = citationsIndex !== -1 && citationsIndex === blocks.length - 1;
  return pinnedLast ? Math.min(at, citationsIndex) : at;
}

/** A new empty Section block — the default the inline `+` inserts (ADR-0024 C-pivot:
 *  born with its headline slot occupied-but-empty, no paragraphs, never a wall of
 *  controls — the foot add-cluster offers +Subheading/+Paragraph/+Image). */
export function newSectionBlock(): SectionBlock {
  return emptySection();
}
