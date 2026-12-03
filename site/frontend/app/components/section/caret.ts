// Caret/selection bridge — DOM Selection ↔ tree character offsets.
//
// The Section editor's truth is the typed tree (section-model); the contentEditable
// line is a PROJECTION of one line's runs. To apply a command we need the selected
// CHARACTER range within a line, independent of how the browser split it into text
// nodes / mark elements. These helpers translate between the two.
//
// They are deliberately small and DOM-only (no React) so the writing surface stays
// a thin controller over the pure model: read the range, call a model command, set
// the new tree, then restore the caret by character offset on the next render.

/** The character offset of a (node, offset) DOM position within `root`, counting
 *  only text content. Walks the line's text nodes in document order. */
export function domOffsetToChar(root: HTMLElement, node: Node, offset: number): number {
  let count = 0;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let current = walker.nextNode();
  while (current) {
    if (current === node) return count + offset;
    count += current.textContent?.length ?? 0;
    current = walker.nextNode();
  }
  // If the position is on an element boundary (e.g. the empty line), clamp.
  return count;
}

/** Locate the (textNode, offset) DOM position for a character offset within
 *  `root`. Used to restore the caret after a model edit re-renders the line. */
export function charToDomPosition(
  root: HTMLElement,
  char: number,
): { node: Node; offset: number } {
  let remaining = char;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let current = walker.nextNode();
  let last: Node | null = null;
  while (current) {
    const len = current.textContent?.length ?? 0;
    if (remaining <= len) return { node: current, offset: remaining };
    remaining -= len;
    last = current;
    current = walker.nextNode();
  }
  if (last) return { node: last, offset: last.textContent?.length ?? 0 };
  // Empty line: position at the element itself.
  return { node: root, offset: 0 };
}

export interface LineSelection {
  start: number;
  end: number;
  collapsed: boolean;
}

/** The current selection expressed as character offsets within `root`, or null if
 *  the selection is outside this line. Order-normalised (start ≤ end). */
export function readLineSelection(root: HTMLElement): LineSelection | null {
  const sel = typeof window !== "undefined" ? window.getSelection() : null;
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) {
    return null;
  }
  const a = domOffsetToChar(root, range.startContainer, range.startOffset);
  const b = domOffsetToChar(root, range.endContainer, range.endOffset);
  const start = Math.min(a, b);
  const end = Math.max(a, b);
  return { start, end, collapsed: start === end };
}

/** Place the caret/selection at [start, end) character offsets within `root`. */
export function setLineSelection(root: HTMLElement, start: number, end: number): void {
  const sel = typeof window !== "undefined" ? window.getSelection() : null;
  if (!sel) return;
  const from = charToDomPosition(root, start);
  const to = charToDomPosition(root, end);
  const range = document.createRange();
  range.setStart(from.node, from.offset);
  range.setEnd(to.node, to.offset);
  sel.removeAllRanges();
  sel.addRange(range);
}

/** The on-screen rectangle of the current selection (for positioning the bubble),
 *  in viewport coordinates, or null. */
export function selectionRect(): DOMRect | null {
  const sel = typeof window !== "undefined" ? window.getSelection() : null;
  if (!sel || sel.rangeCount === 0) return null;
  const rect = sel.getRangeAt(0).getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return null;
  return rect;
}
