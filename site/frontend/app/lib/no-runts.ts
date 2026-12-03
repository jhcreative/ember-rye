// BACKLOG-0512 — no runts from the renderer (PQ-5e: no block ends on a last line of one word, or of two in a block of
// seven or more lines). John, 2026-11-23, after "40." sat alone on a quote's last line on HRH.
//
// The stylesheet does most of it (`text-wrap: balance` on headings and quotes, `pretty` on body copy), but `balance`
// gives up past a handful of lines and `pretty` is not in every engine. So the server renderer also ties a block's
// last words together: the spaces between the last three words become no-break spaces (U+00A0), or between the last
// two when three would run longer than `cap` characters, so a phone column never has to overflow to hold them.
//
// What it does NOT do, on purpose:
//   - It never adds markup (no <span class="nowrap">). The words and their order are unchanged and the stored text is
//     untouched: only the rendered HTML carries the no-break spaces. Browsers copy a no-break space as a plain space
//     and find-in-page matches it as one, so copy/paste and search behave as before (the e2e checks both).
//   - It ties only at a single plain space. A tab, a line break or a run of spaces in the source ends the tie, so a
//     no-break space never stands where the author's whitespace meant something else.
//   - Code blocks, code samples (<pre>) and table cells never come through here; their callers do not call it.

export const NBSP = "\u00a0";

/** The longest tail, in characters, that body copy and headings tie. Measured at 320 wide (the e2e checks that no
 *  tied block runs past its column there). */
export const TIE_CAP = 24;

/** The pull-quote's tail cap: display type on a phone column holds fewer characters a line. */
export const QUOTE_TIE_CAP = 18;

type Gap = { run: number; at: number; tieable: boolean; tail: number };

/**
 * Tie the last words across a block's text runs. `texts[i]` is run i's text, or null for a run that carries no text
 * (a citation marker), which joins the word it touches. Returns the runs' new texts; a run the tie does not reach
 * comes back as the same string.
 */
export function tieRunTexts(
  texts: readonly (string | null)[],
  cap = TIE_CAP,
): (string | null)[] {
  const gaps: Gap[] = [];
  let tail = 0; // characters from the scan position to the block's last visible character
  let seenText = false; // trailing whitespace is skipped until the first visible character
  scan: for (let r = texts.length - 1; r >= 0; r--) {
    const s = texts[r];
    if (!s) continue;
    for (let i = s.length - 1; i >= 0; i--) {
      const ch = s[i];
      if (!/\s/.test(ch) || ch === NBSP) {
        seenText = true;
        tail++;
        continue;
      }
      if (!seenText) continue;
      // A gap is one plain space with visible characters on both sides (the side before it is checked as the scan
      // reaches it: a second whitespace character there marks the gap untieable).
      const prev = i > 0 ? s[i - 1] : prevChar(texts, r);
      const single =
        ch === " " && prev !== null && !(/\s/.test(prev) && prev !== NBSP);
      gaps.push({ run: r, at: i, tieable: single, tail });
      if (!single || gaps.length === 3) break scan;
      tail++; // the gap itself counts toward the next, longer tail
    }
  }
  const tie = (n: number): boolean =>
    gaps.length >= n &&
    gaps.slice(0, n - 1).every((g) => g.tieable) &&
    gaps[n - 1].tail <= cap;
  const n = tie(3) ? 3 : tie(2) ? 2 : 0;
  if (n === 0) return [...texts];
  const out = [...texts];
  for (const g of gaps.slice(0, n - 1)) {
    const s = out[g.run] as string;
    out[g.run] = s.slice(0, g.at) + NBSP + s.slice(g.at + 1);
  }
  return out;
}

function prevChar(
  texts: readonly (string | null)[],
  run: number,
): string | null {
  for (let r = run - 1; r >= 0; r--) {
    const s = texts[r];
    if (s) return s[s.length - 1];
  }
  return null;
}

/** One string's last words tied (a quote, a hero paragraph). */
export function tieTail(text: string, cap = TIE_CAP): string {
  return tieRunTexts([text], cap)[0] as string;
}

/** A block's inline runs with its last words tied: text runs are copied with their new text, other runs (a citation
 *  atom) pass through. The input is never mutated. */
export function tieRuns<T>(
  runs: readonly T[] | undefined,
  cap = TIE_CAP,
): T[] | undefined {
  if (!Array.isArray(runs)) return undefined;
  const textOf = (r: T): string | null => {
    const o = r as { type?: unknown; text?: unknown };
    return o &&
      typeof o === "object" &&
      o.type !== "cite" &&
      typeof o.text === "string"
      ? o.text
      : null;
  };
  const before = runs.map(textOf);
  const after = tieRunTexts(before, cap);
  return runs.map((r, i) =>
    after[i] === before[i] ? r : ({ ...r, text: after[i] } as T),
  );
}
