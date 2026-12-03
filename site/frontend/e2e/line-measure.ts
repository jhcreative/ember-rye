import type { Locator, Page } from "@playwright/test";

// BACKLOG-0510 / 0512 — the rendered lines of a text block, measured in the browser: every word's first box, grouped
// by its top edge. A word is a run of non-space characters, so words tied by a no-break space still count one by one
// (\s matches U+00A0). Counting words this way, not height / line-height, keeps a quote's opening mark (in the flow
// on a phone) and its padding out of the count.

export type BlockLines = { label: string; words: number; lines: string[][] };

/** Runs in the page: the lines of one element. */
export function linesOf(el: Element): string[][] {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const words: [number, string][] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const data = (n as Text).data;
    const re = /\S+/g;
    for (let m = re.exec(data); m; m = re.exec(data)) {
      const range = document.createRange();
      range.setStart(n, m.index);
      range.setEnd(n, m.index + m[0].length);
      const r = range.getClientRects()[0];
      if (r && r.width) words.push([r.top, m[0]]);
    }
  }
  const lines: { top: number; w: string[] }[] = [];
  for (const [top, w] of words) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.top - top) < 6) last.w.push(w);
    else lines.push({ top, w: [w] });
  }
  return lines.map((l) => l.w);
}

/** The lines of one block. */
export async function blockLines(block: Locator): Promise<string[][]> {
  return block.evaluate(linesOf);
}

/** Every visible block on the page matching `selector` (none that holds another match), with its lines. */
export async function pageBlocks(
  page: Page,
  selector: string,
): Promise<BlockLines[]> {
  const all = page.locator(selector);
  const out: BlockLines[] = [];
  for (let i = 0, n = await all.count(); i < n; i++) {
    const el = all.nth(i);
    const skip = await el.evaluate(
      (e, sel) =>
        Boolean(e.querySelector(sel)) || e.getBoundingClientRect().height === 0,
      selector,
    );
    if (skip) continue;
    const lines = await el.evaluate(linesOf);
    const tag = await el.evaluate(
      (e) =>
        `${e.tagName.toLowerCase()} "${(e.textContent ?? "").trim().slice(0, 40)}"`,
    );
    out.push({ label: tag, words: lines.flat().length, lines });
  }
  return out;
}

/**
 * PQ-5e: a block's last line holds one word, or two in a block of seven or more lines. A block of fewer than three
 * words cannot help it and is not counted; nor is a one-line block.
 */
export function runtOf(b: BlockLines): string | null {
  if (b.words < 3 || b.lines.length < 2) return null;
  const last = b.lines[b.lines.length - 1].length;
  if (last === 1 || (last === 2 && b.lines.length >= 7)) {
    const prev = b.lines[b.lines.length - 2];
    return `${b.label}: …${prev.slice(-3).join(" ")} / ${b.lines[b.lines.length - 1].join(" ")}`;
  }
  return null;
}
