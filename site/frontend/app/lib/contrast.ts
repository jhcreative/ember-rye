// WCAG contrast utilities — the math behind the brand-color gate. Implements the
// WCAG 2.1 relative-luminance + contrast-ratio formulas. Pure functions, run
// server-side in the root layout to pick accessible button colors from the
// configured brand color: deterministic (same brand in → same colors out),
// computed once per render, exposed as CSS vars the Button primitive consumes.

const WHITE = "#ffffff";
const BLACK = "#000000";
// The fixed accessible blue (AA on white both ways, 5.57:1) — the fallback when
// the brand color can't carry text accessibly (ADR-0012 lineage).
const ACCESSIBLE_BLUE = "#0066cc";
const AA_NORMAL = 4.5;

function channel(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  const h = hex.replace("#", "");
  const full =
    h.length === 3
      ? h
          .split("")
          .map((x) => x + x)
          .join("")
      : h;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrastRatio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

export interface ButtonColors {
  solidBg: string;
  solidText: string;
  linkColor: string;
  siteTitle: string;
}

// Pick accessible button colors from the brand color:
//   - solid: brand bg with whichever of white/black text contrasts best — but
//     ONLY if that clears AA; otherwise the accessible blue with white text.
//   - text/link: brand if it clears AA on a white background, else the blue.
//   - siteTitle: the site wordmark carries the BRAND when it's dark enough to read
//     on white, else theme-black. A DELIBERATE exception to the link/blue fallback
//     (the title is a link, but here we prioritise branding over link-consistency).
// A non-hex brand (rgb()/oklch() are allowed by the scaffold) yields NaN ratios,
// which fail every gate → safe fallback (blue for links; black for the title).
export function buttonColors(brand: string): ButtonColors {
  const onWhite = contrastRatio(brand, WHITE); // white text on brand (== brand on white)
  const onBlack = contrastRatio(brand, BLACK);
  const bestText = onBlack >= onWhite ? BLACK : WHITE;
  const solidPasses = Math.max(onWhite, onBlack) >= AA_NORMAL;
  const brandReadsOnWhite = onWhite >= AA_NORMAL;
  return {
    solidBg: solidPasses ? brand : ACCESSIBLE_BLUE,
    solidText: solidPasses ? bestText : WHITE,
    linkColor: brandReadsOnWhite ? brand : ACCESSIBLE_BLUE,
    siteTitle: brandReadsOnWhite ? brand : BLACK,
  };
}

// ── HERO-01 Part A — the four-token brand palette (ADR-0025) ──────────────────
//
// The neutral heading fallback: when the brand `primary` is too pale to read as
// text on the page background, headings fall back to this dark neutral — matched
// to the brand's VALUE (a deep near-black) without its hue. "Not Tailor-colour-ed,
// but Tailor-value-d" (John, 2026-06-27). 11.50:1 on the default cream.
// Mirrors $tlr-color-neutral-ink in app/styles/tokens/_colors.scss.
const NEUTRAL_INK = "#333333";

export interface BrandPalette {
  primary: string;
  secondary: string;
  background: string;
  text: string;
}

// The shipped WCAG-complete defaults (ADR-0025 v1.1) — the TS mirror of the
// $tlr-default-brand-* tokens in app/styles/tokens/_colors.scss (TS can't import
// SCSS; keep the two in lockstep). Used as the root-loader fallback when
// site-settings is unreachable, and as the Site-tab seed. Verified AA: 6.11:1.
export const TAILOR_BRAND_DEFAULTS: BrandPalette = {
  primary: "#1E2A38", // navy — chrome, primary fill, headings (when WCAG-safe)
  secondary: "#B06B3C", // cognac — decorative accent only
  background: "#F7F4ED", // cream — page ground
  text: "#585C64", // slate — body copy
};

export interface BrandTheme {
  background: string; // --tlr-color-bg
  text: string; // --tlr-color-text (body)
  heroText: string; // --tlr-hero-text — identity/title over the primary-overlaid hero
  heroOverlay: string; // --tlr-hero-overlay — the colour of the 70% hero scrim (hero-shell.scss)
  quoteOverlay: string; // --tlr-quote-overlay — blockquote image-mask: primary if dark enough, else Tailor blue
  heading: string; // --tlr-color-heading (adaptive: primary or neutral ink)
  brandPrimary: string; // --tlr-color-brand-primary (raw — chrome/accents)
  brandSecondary: string; // --tlr-color-brand-secondary (raw — decorative accent)
  solidBg: string; // --tlr-btn-solid-bg (adaptive: brand or link-blue)
  solidText: string; // --tlr-btn-solid-text
  linkColor: string; // --tlr-btn-link-color (adaptive)
  siteTitle: string; // --tlr-color-site-title
  focusRing: string; // --tlr-color-focus-ring
}

// Derive the full runtime token set from the four brand tokens. THREE adaptive
// decisions, one contrast util (mirrored in core/contrast.py):
//   1. body text  — the slate `text` token verbatim. Its legibility on the
//      background is FORCED at save (the edge 422s a < 4.5:1 pair), so the
//      render path trusts it rather than masking a bad save.
//   2. headings / site title — the brand `primary` when it clears AA as TEXT on
//      the background, else the neutral ink. (Default navy on cream = 13.24:1 →
//      navy.) Never the blue: a heading must not read as a link.
//   3. action fills — the brand `primary` fill carries a WHITE label and is used
//      only when WHITE clears AA on it (John's rule: "too pale for white text →
//      link-blue"); else the accessible blue with white. This is white-label-only
//      by design — NOT best-of-white/black — so a mid-tone like cognac (white-on
//      = 4.19) correctly falls back rather than quietly switching to a dark label.
//      Text-LINK colour is read against the page BACKGROUND, falling back to the
//      blue — never the neutral ink, so a link never looks like a heading.
// Deterministic: same palette in → same tokens out, computed once per render.
export function brandTheme(p: BrandPalette): BrandTheme {
  const primaryOnBg = contrastRatio(p.primary, p.background); // primary AS TEXT on the ground
  const whiteOnPrimary = contrastRatio(WHITE, p.primary); // white LABEL on a primary fill
  const primaryReadsOnBg = primaryOnBg >= AA_NORMAL;
  const fillPasses = whiteOnPrimary >= AA_NORMAL;
  const fill = fillPasses ? p.primary : ACCESSIBLE_BLUE;
  // Heading / site title — GUARANTEED at least AA on the ground: the brand primary
  // when it reads, else the neutral ink when IT reads (light grounds), else the body
  // `text` colour — which the save gate forces to ≥ 4.5:1 on the ground, so a heading
  // can never be sub-AA. (Fixes the #333-on-a-dark-ground gap: #333 on #8b8679 is only
  // 3.6:1; the fixed neutral isn't universally legible — John, 2026-06-27.)
  const headingColor = primaryReadsOnBg
    ? p.primary
    : contrastRatio(NEUTRAL_INK, p.background) >= AA_NORMAL
      ? NEUTRAL_INK
      : p.text;
  return {
    background: p.background,
    text: p.text,
    // Hero identity/title sit over the image + a 30% primary overlay (image-hero.scss).
    // Use the brand background when it reads on the primary tint (a dark primary darkens
    // the image → the light ground pops); else white. A heuristic over the unknown photo,
    // backed by the overlay + the title's text-shadow.
    heroText: contrastRatio(p.background, p.primary) >= AA_NORMAL ? p.background : WHITE,
    // The 30% hero scrim's colour: the brand primary when it's dark enough to actually
    // darken the image (white reads on it — the same fillPasses test), else pure black —
    // the neutral darkening scrim (John's "#000 if the primary is weak", the overlay
    // analogue of the heading's #333 fallback).
    heroOverlay: fillPasses ? p.primary : BLACK,
    // The blockquote image-background mask (John, 2026-07-15): the brand primary when it's
    // dark enough to carry white text (the SAME fillPasses test as the hero), else Tailor
    // blue (ACCESSIBLE_BLUE) — a branded dark fallback rather than the hero's neutral black,
    // so a too-pale primary still yields a legible, on-brand mask. Shown in editor + display.
    quoteOverlay: fillPasses ? p.primary : ACCESSIBLE_BLUE,
    heading: headingColor,
    brandPrimary: p.primary,
    brandSecondary: p.secondary,
    solidBg: fill,
    solidText: WHITE, // always a white label (John's rule); the fill guarantees AA
    linkColor: primaryReadsOnBg ? p.primary : ACCESSIBLE_BLUE,
    siteTitle: headingColor,
    focusRing: fill,
  };
}
