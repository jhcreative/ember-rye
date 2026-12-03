// The Tailor mark — the saddle-stitch segment (ADR-0010, jhc-agency docs/adr, Jony; accepted by
// John 2026-10-06: "approve").
//
// ONE DRAWING. The mark is NavMenuIcon's stitch, not a lookalike of it: one stroke, repeated at
// one pitch. This file holds that stroke and that pitch; NavMenuIcon is built from it, and a test
// (tailor-mark.test.ts) proves the nav icon still renders byte-for-byte what v1.0.4 shipped. A
// change to the mark is a change to TAILOR_STITCH, made under a revision of ADR-0010 — the nav
// icon is now a brand asset, so "make the menu icon clearer" is a brand change too.
//
//   lean   40.0° from horizontal, rising right ('/')   run 5.332 · rise 4.474 · length 6.960
//   stroke 2.112, round caps (a thread is round in section; square caps read as dashes)
//   pitch  5.520 horizontal, stroke to stroke — clear gap 1.436 square to the strokes
//
// COUNT (§2): 3 is the mark, everywhere and by default. 4 is unrepresentable by type (an even
// row has no centre). 5 only where the mark stands alone at ≥ 180 px — never beside the name,
// in a band, in the nav, or below 180 px, where it closes into a hatched bar.
//
// COLOUR (§5): `currentColor`, always. Cream on navy, navy on cream — the ground decides, so the
// mark cannot be mis-coloured per context. Never cognac (3.47 : 1 on navy against 13.24 : 1),
// never a gradient, never a client's brand colour.
//
// SIZE: the viewBox is the painted bounds (caps included), so the component sizes by HEIGHT —
// set `height` (or a font-relative height in CSS) and the width follows at 2.807 : 1.

/** The stitch, in NavMenuIcon's 24-unit box, and the pitch it repeats at (ADR-0010 §1). */
export const TAILOR_STITCH = {
  x1: 3.814,
  y1: 14.237,
  x2: 9.146,
  y2: 9.763,
  stroke: 2.112,
  pitch: 5.52,
} as const;

/** 3 is the mark; 5 only stands alone at ≥ 180 px. 4 is deliberately not a member. */
export type TailorMarkCount = 3 | 5;

export interface TailorStroke {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

// The table is stated to three decimals; 3.814 + 5.52 in binary is 9.334000000000001, and that
// tail would reach the rendered attribute. Rounding to the table's own precision keeps the
// emitted markup equal to the literal numbers the nav icon shipped with.
const at3 = (v: number) => Math.round(v * 1000) / 1000;

/** The stroke list: stroke i is the stitch shifted right by i × pitch. */
export function tailorStitchStrokes(count: TailorMarkCount): readonly TailorStroke[] {
  const { x1, y1, x2, y2, pitch } = TAILOR_STITCH;
  return Array.from({ length: count }, (_, i) => ({
    x1: at3(x1 + i * pitch),
    y1,
    x2: at3(x2 + i * pitch),
    y2,
  }));
}

/** The painted bounds of `count` round-capped stitches, as a viewBox string. */
function paintedViewBox(count: TailorMarkCount): string {
  const strokes = tailorStitchStrokes(count);
  const half = TAILOR_STITCH.stroke / 2;
  const last = strokes[strokes.length - 1];
  const minX = at3(TAILOR_STITCH.x1 - half);
  const minY = at3(TAILOR_STITCH.y2 - half);
  const w = at3(last.x2 + half - minX);
  const h = at3(TAILOR_STITCH.y1 + half - minY);
  return `${minX} ${minY} ${w} ${h}`;
}

export interface TailorMarkProps {
  /** 3 (default) everywhere; 5 only on a stand-alone tile ≥ 180 px. */
  count?: TailorMarkCount;
  /** Gives the mark an accessible name (role="img"). Omit it beside the visible word "Tailor". */
  title?: string;
  className?: string;
}

// BACKLOG-0450 AC-1 — the mark's own size, the footer's floor (9px tall, the footer-mark rule in workbench.scss).
// An inline <svg> with a viewBox and no width/height takes its container's width, so on a page
// that never loaded workbench.scss (a Workbench "Page not found", rockstarblends.com 2026-10-22)
// three stitches filled the window. These attributes are only the fallback: any CSS width or
// height outranks a presentation attribute, so the house rule still sets the size.
const INTRINSIC_HEIGHT = 9;

/** Width and height attributes at INTRINSIC_HEIGHT, the width from the painted aspect. */
function intrinsicSize(count: TailorMarkCount): { width: number; height: number } {
  const [, , w, h] = paintedViewBox(count).split(" ").map(Number);
  return { width: at3((INTRINSIC_HEIGHT * w) / h), height: INTRINSIC_HEIGHT };
}

export function TailorMark({ count = 3, title, className }: TailorMarkProps) {
  const { width, height } = intrinsicSize(count);
  return (
    <svg
      className={className}
      width={width}
      height={height}
      viewBox={paintedViewBox(count)}
      fill="none"
      stroke="currentColor"
      strokeWidth={TAILOR_STITCH.stroke}
      strokeLinecap="round"
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : "true"}
      focusable="false"
    >
      {tailorStitchStrokes(count).map((s) => (
        <line key={s.x1} x1={s.x1} y1={s.y1} x2={s.x2} y2={s.y2} />
      ))}
    </svg>
  );
}
