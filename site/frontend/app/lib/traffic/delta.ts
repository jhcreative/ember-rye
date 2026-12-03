// The end-of-row change against the previous equal period (Jony §2.4, D-13, D-14).
//
// NEVER COLORED. "Up" is good for pages people read and bad for broken links; color would put
// a judgment on the number that the row's own name carries better. The glyph plus the word or
// number is the whole signal, so nothing is lost in grayscale, forced colors or print.
//
// COMPUTED FROM THE TWO TOTALS, not from the API's `change_pct`, because the rule depends on
// the size of the previous total (percent at ≥ 20, absolute below) and on its coverage.
//
// COVERAGE IS A THREE-WAY FACT: true (the previous period was fully recorded), false (it was
// not), null (the caller doesn't know). The Traffic tab passes the API's
// `previous_coverage_complete` (C-21); a statement passes whether `last_month` exists. Unknown or
// uncovered + a zero previous period is the day-one case — the
// log began this week, so last week is empty because nothing was RECORDED, not because nothing
// came. That must read "—", never "new". A non-zero previous total with unknown coverage is
// shown as a change: it is the server's own count, and hiding it would be a guess too.

export interface Delta {
  text: string;
  speech: string;
}

export function periodDelta(
  total: number,
  previous: number,
  opts: { previousCovered: boolean | null; words: string },
): Delta {
  const unknown: Delta = { text: "—", speech: "not enough history to compare" };
  if (opts.previousCovered === false) return unknown;
  if (previous === 0 && opts.previousCovered !== true) return unknown;
  if (total === previous) return { text: "no change", speech: `no change from ${opts.words}` };
  if (previous === 0) return { text: "new", speech: `none in ${opts.words}` };

  const up = total > previous;
  const glyph = up ? "▲" : "▼";
  const dir = up ? "up" : "down";
  const diff = Math.abs(total - previous);
  if (previous < 20) {
    return { text: `${glyph} ${diff}`, speech: `${dir} ${diff} from ${opts.words}` };
  }
  // Whole percent, rounded half-up. (diff * 100) / previous keeps 22.5 exact in floating point.
  const pct = Math.floor((diff * 100) / previous + 0.5);
  if (pct === 0) {
    return { text: `${glyph} <1%`, speech: `${dir} less than 1% from ${opts.words}` };
  }
  return { text: `${glyph} ${pct}%`, speech: `${dir} ${pct}% from ${opts.words}` };
}
