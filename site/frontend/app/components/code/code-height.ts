// The grow-from-short height of an inline code editor (BACKLOG-0437, John 2026-10-17): "make it
// 40% of current height when empty, and enable box to grow vertically as user types up until the
// current height, then code scrolls within."
//
// Pure maths, so the rule is tested without a browser. The callers feed it what Monaco measures
// (each editor's content height, reported on `onDidContentSizeChange`, which fires when the
// content's HEIGHT changes, i.e. per line, never per character) and what the DOM measures (the
// chrome: column headers, the narrow layout's language strip, borders). One box height comes back
// for the whole editor, because the columns grow TOGETHER, to the tallest (John's call), so a row
// of three never has ragged bottoms.

/** Monaco's line height in every Tailor code editor (CodeEditor.tsx sets it). */
export const CODE_LINE_HEIGHT = 22;
/** Today's inline box, the one the editor grows to before its code scrolls inside. */
export const CODE_BOX_CAP = 420;
/** 40% of the cap: the empty box (168px). */
export const CODE_BOX_EMPTY = Math.round(CODE_BOX_CAP * 0.4);
/** An empty editor still shows this many lines in each column (AC-1). */
export const CODE_MIN_LINES = 5;

/** The empty height: 168px, unless five lines plus the chrome need more (then five lines wins). */
export function codeBoxFloor(chrome: number): number {
  return Math.max(CODE_BOX_EMPTY, Math.ceil(chrome + CODE_MIN_LINES * CODE_LINE_HEIGHT));
}

/**
 * The box height for content `contentHeights` (one per visible column) under `chrome` px of
 * header: the tallest column plus its chrome, never below the empty height, never above `cap`.
 * A cap below the floor yields the floor (five lines always show). Non-finite or negative
 * measurements count as empty rather than poisoning the result.
 */
export function codeBoxHeight(
  contentHeights: readonly number[],
  chrome: number,
  cap: number = CODE_BOX_CAP,
): number {
  const floor = codeBoxFloor(chrome);
  const tallest = contentHeights.reduce((m, h) => (Number.isFinite(h) && h > m ? h : m), 0);
  return Math.min(Math.max(cap, floor), Math.max(floor, Math.ceil(chrome + tallest)));
}
