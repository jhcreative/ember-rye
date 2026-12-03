// BACKLOG-0546 — the image hero's scrim, as a per-site setting: a SHAPE and a STRENGTH.
//
// Today every image hero carries a 70% wash of the brand primary over the whole photograph
// (hero-shell.scss, John 2026-08-16). Right for an unknown photo; wrong for a site whose photo IS
// the brand (Ember & Rye's sunset went navy). So a site may choose:
//
//   full      — today's wash over the whole photograph, at the chosen strength.
//   gradient  — the same colour only where the hero's words sit: an ellipse behind the identity,
//               title and scroll cue, and a strip under the nav. The rest of the photograph keeps
//               its own colours.
//
// THE FLOOR. Whatever strength a site picks, the words must read. We do not know the photograph,
// so the floor assumes the worst one, pure white, and finds the least scrim at which the hero's
// text colour clears AA 4.5:1 over (overlay at p% over white). Strength is raised to that floor,
// never lowered. On `full` that wash is what the words read against.
//
// THE GRADIENT CARRIES CONTRAST IN THE LETTERS (John, 2026-12-02: "the blue fade behind text is
// sort of abrupt - can you lower the center of the circular target and extend the fade out
// distance so it's more graceful - the letter-shadowing should be enough to WCAG us"). WCAG
// measures a glyph against what is directly behind it, so the gradient shape gives the hero's
// words a halo in the overlay colour: stacked text-shadows at 1px and 3px sit under every stroke
// (on a white photograph they composite to near the overlay itself), and two wide soft ones lift
// the word off the picture. The oval is then free to be atmosphere: centred on the title's
// wordmark (measured), at about two thirds of the floored strength, falling off over its whole radius
// on an eased curve with no edge. Measured on Ember & Rye (words hidden, halo kept, every glyph
// pixel), at 1440x900 and 390x844: title 10.4, name 11.0, sub-line 10.5, nav 8.7, toggle 14.3,
// scroll cue 4.3 (a graphic, 3:1 needed). `full` is unchanged.
//
// EMPTY WHEN UNSET (PP-8). Both NULL prints nothing: hero-shell.scss falls back to its own 70%
// wash, so every existing site renders byte-for-byte as before. A site that sets only a shape or
// only a strength gets the other's default (full, 70).
//
// DEFENCE IN DEPTH. The backend accepts only the enum and an integer 0 … 90; this module re-checks
// both, and the overlay is a hex the palette already validated. Anything else prints nothing.

import { contrastRatio } from "./contrast";

export type HeroScrimShape = "full" | "gradient";

export const HERO_SCRIM_DEFAULT = 70;
export const HERO_SCRIM_MIN = 0;
export const HERO_SCRIM_MAX = 90;
const AA_NORMAL = 4.5;
const HEX = /^#[0-9a-fA-F]{6}$/;

// The gradient's geometry, as fractions of the hero box. The ellipse is centred on the identity
// and title column and reaches the scroll cue; its core (full strength) is the inner 72% of the
// radius, measured at 1440×900 and 390×844 to hold the mark, the name, the title and the cue.
// The 220px floor on the width is the phone's: a two-line title is 200px wide at 390, and 32% of
// 390 would leave its corners in the falloff. It is a media query, not max(): Chromium refuses a
// math function as a gradient's ellipse size, and an invalid value would drop the scrim entirely.
// 687px is where 32% of the width falls below 220px. The nav strip covers the pillar row
// (desktop) and the menu button (phone).
// The centre is the wordmark's, measured (lib/hero-scrim-anchor.ts sets --tlr-hero-scrim-at);
// the percentages are where the lockup sits on a typical hero, for the paint before that runs.
const ELLIPSE_WIDE = "ellipse 50% 58% at var(--tlr-hero-scrim-at,50% 22%)";
const ELLIPSE_NARROW = "ellipse 330px 46% at var(--tlr-hero-scrim-at,50% 15%)";
const NARROW_MAX = "687px";
// The oval's core, as a share of the floored strength: the halo carries the words (above).
const CORE_SHARE = 0.65;
// The falloff, [position along the radius, share of the core]: an ease-out with no edge.
const FALLOFF: ReadonlyArray<readonly [number, number]> = [
  [0, 1],
  [18, 0.97],
  [34, 0.88],
  [50, 0.7],
  [64, 0.5],
  [76, 0.31],
  [87, 0.15],
  [95, 0.05],
  [100, 0],
];
// The strip under the nav: solid behind the links, then eased out over 5.5rem.
const NAV_SOLID = "2.5rem";
// The words that take the halo, and the scroll cue (an SVG, so a drop-shadow, not a text-shadow).
const HALO_WORDS =
  ":root .tlr-hero :is(.tlr-hero__title,.tlr-hero__subtitle,.tlr-hero__name)," +
  ":root .tlr-hero .tlr-menu-list>li>a";
const HALO_CUE = ":root .tlr-hero .tlr-hero__scrollcue";

function rgb(hex: string): [number, number, number] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [
    number,
    number,
    number,
  ];
}

function toHex(c: number[]): string {
  return `#${c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;
}

/** The overlay at p% composited over white, in sRGB, as `color-mix(in srgb, …)` paints it. */
export function overWhite(overlay: string, percent: number): string {
  const a = percent / 100;
  return toHex(rgb(overlay).map((v) => a * v + (1 - a) * 255));
}

/**
 * The least whole percent at which `text` clears AA over (overlay at p% over white). 100 when even
 * a solid overlay fails, which a palette whose hero text was chosen against its primary never does.
 */
export function heroScrimFloor(overlay: string, text: string): number {
  for (let p = 0; p <= 100; p += 1) {
    if (contrastRatio(text, overWhite(overlay, p)) >= AA_NORMAL) return p;
  }
  return 100;
}

// THE IMAGE QUOTE, BEHIND THE WORDS TOO (John, 2026-12-01: "the quote bands read as thin dark
// strips"). The same choice reaches Tailor's image blockquote: with the gradient shape the quote
// grows taller (QUOTE_PAD above and below the words) and its scrim covers only the band the words
// sit in, at the floor for the quote's own pair (--tlr-quote-overlay under white text, the
// blockquote's text-on-brand), so the photograph reads at full strength above and below them.
// The band reaches 1.5rem past the words' box on each side. Unset, both properties are undefined
// and the quote keeps its 60% wash and its padding.
const QUOTE_PAD = "clamp(5rem,4rem + 6vw,9rem)";
const QUOTE_TEXT = "#ffffff";

/** The image quote's declarations for the gradient shape, or "" (see above). */
export function quoteScrimStyle(
  shape: string | null | undefined,
  quoteOverlay: string,
): string {
  if (shape !== "gradient" || !HEX.test(quoteOverlay)) return "";
  const tint = `color-mix(in srgb,${quoteOverlay} ${heroScrimFloor(quoteOverlay, QUOTE_TEXT)}%,transparent)`;
  return (
    `:root{--tlr-quote-pad:${QUOTE_PAD};--tlr-quote-scrim:linear-gradient(to bottom,transparent 0,` +
    `${tint} calc(var(--tlr-quote-pad) - 1.5rem),${tint} calc(100% - var(--tlr-quote-pad) + 1.5rem),` +
    `transparent 100%)}`
  );
}

/**
 * BACKLOG-0549 — the lead section's drop cap off; "" unless set to false. The reset is the one
 * module pillars already use (app.scss, `.tlr-page-column--module`), one step more specific.
 */
export function dropCapStyle(on: boolean | null | undefined): string {
  return on === false
    ? ":root .tlr-section--lead>p:first-of-type::first-letter{float:none;font:inherit;" +
        "line-height:inherit;padding:0;margin:0;color:inherit}"
    : "";
}

/**
 * BACKLOG-0554 — section headings, block titles and FAQ questions set left; "" unless 'left'. The
 * house default centres them (John, 2026-07-01); a site that leads with left-set rows asks for left.
 * One heading style (BACKLOG-0570, Jony's second walk): the same setting puts every section-level
 * title (a section's h2, the FAQ, gallery, call-to-action, card-grid and feed titles) on the one
 * --tlr-h2-size token, where the house default sizes several of them as smaller labels.
 */
export function headingAlignStyle(align: string | null | undefined): string {
  return align === "left"
    ? ":root main :is(.tlr-section>h2,.tlr-faq-title,.tlr-gallery-title,.tlr-cta-title," +
        ".tlr-page-card-grid-title,.tlr-feed-title){text-align:left;font-size:var(--tlr-h2-size)}" +
        ":root main .tlr-faq .tlr-disclosure-summary{justify-content:flex-start;text-align:left}" +
        // Left-set questions are ragged, so the pointers take one column at the right edge
        // instead of trailing each line (Jony's second walk, 2026-12-02).
        ":root main .tlr-faq .tlr-disclosure-pointer{margin-inline-start:auto}" +
        // One content edge (GW1): a text section and the Learn-more grid sit on the column's left
        // edge with everything else, instead of centred in a narrower measure.
        // (Specific enough to outrank the public column's own centring of a text section, which
        // reads body:not([data-editor]) and :has(); the editor is left as it is.)
        ":root body:not([data-editor]) main .tlr-page-column .tlr-section.tlr-section:not(.tlr-section--has-image)," +
        ":root main :is(.tlr-page-card-grid,.tlr-page-card-grid-title){margin-inline:0}"
    : "";
}

/** BACKLOG-0546 — drop the in-column page title under an image hero; "" unless set to false. */
export function heroColumnTitleStyle(show: boolean | null | undefined): string {
  // The deck goes with the title: the two are a pair in the column (page-view.tsx), and a deck
  // under the hero's own deck read twice on a product page (Ember & Rye's nights, 2026-12-01).
  return show === false
    ? ":root .tlr-hero-content .tlr-page-title-display.tlr-hero-column-title," +
        ":root .tlr-hero-content .tlr-page-subtitle.tlr-hero-column-subtitle{display:none}" +
        // BACKLOG-0566 (H4): the column's 3rem top pad was tuned with the title's own top margin
        // above it, and is 2px short of the 50px docked band. Without the title, the first block
        // (Ember & Rye's "Next night" card) settled with its top edge under the band; the column
        // clears the band and then takes the air.
        ":root .tlr-hero-content{padding-top:calc(var(--tlr-bar-h,50px) + 2rem)}"
    : "";
}

/**
 * The declaration root.tsx prints, or "" when there is nothing to say. `overlay` and `text` are
 * the theme's --tlr-hero-overlay and --tlr-hero-text (lib/contrast.ts brandTheme).
 */
export function heroScrimStyle(
  shape: string | null | undefined,
  strength: number | null | undefined,
  overlay: string,
  text: string,
): string {
  const knownShape = shape === "full" || shape === "gradient" ? shape : null;
  const knownStrength =
    typeof strength === "number" &&
    Number.isInteger(strength) &&
    strength >= HERO_SCRIM_MIN &&
    strength <= HERO_SCRIM_MAX
      ? strength
      : null;
  if (
    (knownShape === null && knownStrength === null) ||
    !HEX.test(overlay) ||
    !HEX.test(text)
  ) {
    return "";
  }
  const percent = Math.max(
    knownStrength ?? HERO_SCRIM_DEFAULT,
    heroScrimFloor(overlay, text),
  );
  const mix = (p: number) =>
    `color-mix(in srgb,${overlay} ${+p.toFixed(1)}%,transparent)`;
  if (knownShape !== "gradient")
    return `:root{--tlr-hero-scrim:${mix(percent)}}`;
  const core = percent * CORE_SHARE;
  const nav =
    `linear-gradient(to bottom,${mix(core)} 0,${mix(core)} ${NAV_SOLID},` +
    `${mix(core * 0.6)} 4rem,${mix(core * 0.25)} 6rem,transparent 8rem)`;
  const words = (ellipse: string) =>
    `radial-gradient(${ellipse},${FALLOFF.map(([at, share]) => `${mix(core * share)} ${at}%`).join(",")}),${nav}`;
  const halo = `0 0 1px ${overlay},0 0 3px ${mix(75)},0 0 8px ${mix(50)},0 0 24px ${mix(35)}`;
  return (
    `:root{--tlr-hero-scrim:${words(ELLIPSE_WIDE)}}` +
    `@media (max-width:${NARROW_MAX}){:root{--tlr-hero-scrim:${words(ELLIPSE_NARROW)}}}` +
    `${HALO_WORDS}{text-shadow:${halo}}` +
    `${HALO_CUE}{filter:drop-shadow(0 0 1px ${overlay}) drop-shadow(0 0 6px ${mix(55)})}`
  );
}
