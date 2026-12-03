import type { Page } from "@playwright/test";

// The caret's line keys, per platform (v1.0.3 gate, 2026-10-04).
//
// Home and End are not line keys on macOS. In a contentEditable, Chromium on a Mac maps them to
// "scroll to the top/bottom of the document": while nothing can scroll they happen to move the
// caret (a one-line paragraph's document start IS its line start), and the moment the editor pane
// can scroll they move nothing at all. So `Home → Shift+End` selected the line on a short page and
// selected NOTHING on a page whose editor pane had scrolled, and every spec built on it passed or
// failed on what an earlier spec had left on the page. Measured: on `about` with the pane at
// scrollTop 0 the selection was "click here"; with two more sections saved (scrollTop 138) the
// caret stayed at offset 10 and the selection was "" — no handler prevented the keys.
//
// The Mac's own line keys are ⌘← / ⌘→, which is what a Mac author presses. Linux CI keeps
// Home/End. The product is unchanged: this is the harness pressing the keys the platform means.
const MAC = process.platform === "darwin";
const LINE_START = MAC ? "Meta+ArrowLeft" : "Home";
const LINE_END = MAC ? "Meta+ArrowRight" : "End";

export async function caretToLineStart(page: Page) {
  await page.keyboard.press(LINE_START);
}

export async function caretToLineEnd(page: Page) {
  await page.keyboard.press(LINE_END);
}

/** Select the whole active line from the keyboard — the same selectionchange → bubble path a mouse drag drives. */
export async function selectActiveLine(page: Page) {
  await caretToLineStart(page);
  await page.keyboard.press(`Shift+${LINE_END}`);
}
