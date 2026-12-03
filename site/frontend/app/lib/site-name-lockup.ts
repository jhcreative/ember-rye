// The site-name lockup's fit (John, 2026-08-01) — the pure half.
//
// The lockup is two lines that read as ONE graphic unit: the site's name in the display
// face, and a smaller, lighter sub-line beneath it, set to span EXACTLY the name's width so
// both edges line up. This module answers the only question that needs arithmetic: given
// what the two lines actually measure, how should the sub-line be tracked (and, if it is
// too wide to track, how far scaled down) to land on both edges?
//
// WHY THE ANSWER IS UNITLESS, AND WHY THAT IS THE WHOLE DESIGN.
//
// In the hero, the name's font-size is not a constant — it INTERPOLATES as the reader
// scrolls (`--hero-p` drives it from its rest size down to the docked band's size). A fit
// computed in PIXELS would be correct at exactly one scroll position and visibly wrong at
// every other, and it would have to be recomputed every frame to keep up.
//
// So this returns RATIOS: tracking in `em` of the sub's own size, and a scale on the sub's
// size. Both lines' widths scale linearly with font-size, so their ratio does not change —
// which means a fit measured once at ANY size is correct at EVERY size. One measurement
// serves the header, the hero at rest, the hero docked, and every frame between them.
// `fitIsScaleInvariant` in the test suite is that claim, asserted.

/** The sub-line's rendered form: how far to track it, and how far to scale it down. */
export interface LockupFit {
  /** Letter-spacing for the sub-line, in `em` of the SUB's own font-size. */
  trackingEm: number;
  /** Multiplier on the sub-line's base font-size. ≤ 1 — the sub never grows. */
  sizeScale: number;
}

/** The measurements the fit is computed from. All widths in the same unit (px). */
export interface LockupMeasurements {
  /** Rendered width of the name line — the target both edges must meet. */
  nameWidth: number;
  /** NATURAL width of the sub-line: measured with no tracking and no scale applied. */
  subWidth: number;
  /** The sub-line's rendered font-size, to convert a px gap into `em`. */
  subFontSize: number;
  /** How many characters the sub-line has (the gaps between them carry the tracking). */
  subChars: number;
}

/** The identity fit — one line, or nothing measurable to fit. */
export const NO_FIT: LockupFit = { trackingEm: 0, sizeScale: 1 };

// Tracking a short sub-line under a long name can demand an enormous gap between its few
// letters. Past a point that stops reading as a word and starts reading as separated
// letters, so the fit gives up on meeting the edges rather than destroying the word — the
// line stays centred and simply falls short. Legibility outranks the alignment.
//
// TIGHTENED 0.9 → 0.4 (John, 2026-08-01: "reduce the letter-spacing"). This cap is the only
// place letter-spacing is a value anyone can set — everywhere else it is DERIVED, because it
// is what makes the two edges line up, and a line cannot be both justified and independently
// spaced. So the ask lands here, on how far the fit is allowed to go before it stops.
//
// At 0.4em a sub still reaches the name's edges in every ordinary case; what changes is the
// extreme one — a very short subtitle under a long name now stays a word instead of becoming
// a row of separated letters. The other half of the same instruction does more of the work:
// a sub 3pt larger and set in caps is much wider to begin with, so far less tracking is
// asked for at all.
const MAX_TRACKING_EM = 0.4;
// Tightening is available but tiny: negative tracking closes the sidebearings the designer
// drew, and past a hair it reads as a typographic mistake rather than a fitted line.
const MIN_TRACKING_EM = -0.04;
// A sub-line that is naturally wider than the name is scaled down to fit — but only so far.
// Below this it is no longer a legible second line, and the honest outcome is a line that
// slightly overhangs rather than one nobody can read.
const MIN_SIZE_SCALE = 0.6;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/**
 * Compute the sub-line's tracking and scale so it spans the name's width.
 *
 * Returns the identity fit when there is nothing to solve: a missing or nonsensical
 * measurement, or a sub-line of fewer than two characters (tracking lives in the GAPS
 * between characters — one character has none, and stretching the glyph itself is a
 * different decision than fitting a line).
 */
export function fitSubline(m: LockupMeasurements): LockupFit {
  const { nameWidth, subWidth, subFontSize, subChars } = m;
  const measurable =
    Number.isFinite(nameWidth) &&
    Number.isFinite(subWidth) &&
    Number.isFinite(subFontSize) &&
    nameWidth > 0 &&
    subWidth > 0 &&
    subFontSize > 0 &&
    subChars >= 2;
  if (!measurable) return NO_FIT;

  // The sub is WIDER than the name: scale it down toward the target. Scaling first (rather
  // than only tightening) keeps the letterforms as drawn — a smaller line is still the
  // typeface, a crushed one is not.
  let sizeScale = 1;
  let effectiveSubWidth = subWidth;
  if (subWidth > nameWidth) {
    sizeScale = clamp(nameWidth / subWidth, MIN_SIZE_SCALE, 1);
    effectiveSubWidth = subWidth * sizeScale;
  }

  // Distribute the remaining difference across the gaps BETWEEN characters. There are
  // `subChars - 1` of them: CSS letter-spacing also adds a gap after the LAST character,
  // which the renderer cancels with a negative end margin — so the arithmetic here is the
  // arithmetic of the visible line, not of the box the browser first lays out.
  const gaps = subChars - 1;
  const deficitPx = nameWidth - effectiveSubWidth;
  // Converted through the sub's ACTUAL rendered size (base × scale) so the `em` is
  // expressed in the units the CSS will apply it in.
  const trackingEm = deficitPx / gaps / (subFontSize * sizeScale);

  return {
    trackingEm: clamp(trackingEm, MIN_TRACKING_EM, MAX_TRACKING_EM),
    sizeScale,
  };
}

/**
 * Count the characters the tracking will be distributed between.
 *
 * Uses grapheme segmentation where the platform has it: a letter with a combining accent,
 * an emoji flag or a ZWJ sequence is ONE thing the reader sees and ONE gap the browser
 * puts space after, while `String.length` would count it as two or more and under-track the
 * line. Falls back to code points (not UTF-16 units, so an astral character still counts
 * once) where `Intl.Segmenter` is missing.
 */
export function countSubChars(text: string): number {
  const s = text.trim();
  if (s.length === 0) return 0;
  const Segmenter = (Intl as unknown as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
  if (Segmenter) {
    return [...new Segmenter(undefined, { granularity: "grapheme" }).segment(s)].length;
  }
  return [...s].length;
}
