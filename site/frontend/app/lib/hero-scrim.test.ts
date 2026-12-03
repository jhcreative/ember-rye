import { describe, expect, it } from "vitest";
import { chromeStyle } from "./chrome-style";
import { brandTheme, contrastRatio, TAILOR_BRAND_DEFAULTS } from "./contrast";
import {
  dropCapStyle,
  headingAlignStyle,
  heroColumnTitleStyle,
  heroScrimFloor,
  heroScrimStyle,
  overWhite,
  quoteScrimStyle,
} from "./hero-scrim";

// BACKLOG-0546 — the image hero's scrim as a site setting, floored to AA.
describe("heroScrimStyle", () => {
  const navy = "#1F2E4D";
  const paper = "#F6F1E6";

  it("prints nothing when unset, so every existing site renders as before (PP-8)", () => {
    expect(heroScrimStyle(null, null, navy, paper)).toBe("");
    expect(heroScrimStyle(undefined, undefined, navy, paper)).toBe("");
    const theme = brandTheme(TAILOR_BRAND_DEFAULTS);
    expect(chromeStyle({}, theme.quoteOverlay, theme)).toBe(
      chromeStyle({}, theme.quoteOverlay),
    );
  });

  it("computes the floor: the least scrim at which the hero text clears 4.5:1 over white", () => {
    const floor = heroScrimFloor(navy, paper);
    expect(contrastRatio(paper, overWhite(navy, floor))).toBeGreaterThanOrEqual(
      4.5,
    );
    expect(contrastRatio(paper, overWhite(navy, floor - 1))).toBeLessThan(4.5);
    expect(floor).toBe(70); // Ember & Rye: Last Light under Paper text
    expect(heroScrimFloor("#000000", "#ffffff")).toBe(54);
  });

  it("raises a strength below the floor, keeps one above it", () => {
    expect(heroScrimStyle("full", 20, navy, paper)).toBe(
      ":root{--tlr-hero-scrim:color-mix(in srgb,#1F2E4D 70%,transparent)}",
    );
    expect(heroScrimStyle("full", 85, navy, paper)).toContain("#1F2E4D 85%");
  });

  it("draws the gradient: an eased oval on the title, a halo under the words (John 2026-12-02)", () => {
    const css = heroScrimStyle("gradient", null, navy, paper);
    expect(css).toMatch(
      /^:root\{--tlr-hero-scrim:radial-gradient\(ellipse 50% 58% at var\(--tlr-hero-scrim-at,50% 22%\),/,
    );
    // The core is two thirds of the floored 70 (45.5), easing out to nothing with no edge.
    expect(css).toContain("color-mix(in srgb,#1F2E4D 45.5%,transparent) 0%");
    expect(css).toContain("color-mix(in srgb,#1F2E4D 31.8%,transparent) 50%");
    expect(css).toContain("color-mix(in srgb,#1F2E4D 0%,transparent) 100%)");
    expect(css).toContain("linear-gradient(to bottom,");
    expect(css).toContain("transparent 8rem)");
    // The phone's oval is at least 330px wide, by media query (Chromium refuses max() there).
    expect(css).toContain(
      "@media (max-width:687px){:root{--tlr-hero-scrim:radial-gradient(ellipse 330px 46% at var(--tlr-hero-scrim-at,50% 15%)",
    );
    expect(css).not.toContain("max(");
    // The halo carries the contrast: tight shadows in the overlay under every stroke.
    expect(css).toContain(
      ":root .tlr-hero :is(.tlr-hero__title,.tlr-hero__subtitle,.tlr-hero__name)," +
        ":root .tlr-hero .tlr-menu-list>li>a{text-shadow:0 0 1px #1F2E4D,",
    );
    expect(css).toContain(
      ":root .tlr-hero .tlr-hero__scrollcue{filter:drop-shadow(0 0 1px #1F2E4D)",
    );
  });

  it("a shape alone takes strength 70; a strength alone takes the full shape", () => {
    expect(heroScrimStyle(null, 80, navy, paper)).toBe(
      ":root{--tlr-hero-scrim:color-mix(in srgb,#1F2E4D 80%,transparent)}",
    );
    expect(heroScrimStyle("gradient", null, "#000000", "#ffffff")).toContain(
      "#000000 45.5%",
    );
  });

  it("the full shape prints no halo: sites on full are unchanged", () => {
    expect(heroScrimStyle("full", 70, navy, paper)).toBe(
      ":root{--tlr-hero-scrim:color-mix(in srgb,#1F2E4D 70%,transparent)}",
    );
  });

  it("drops anything outside the two shapes: it lands in an inline <style>", () => {
    expect(heroScrimStyle("radial", null, navy, paper)).toBe("");
    expect(heroScrimStyle(null, 95, navy, paper)).toBe("");
    expect(heroScrimStyle(null, 60.5, navy, paper)).toBe("");
    expect(heroScrimStyle("full", 60, "red}body{", paper)).toBe("");
    expect(
      heroScrimStyle("full;}x{", "60" as unknown as number, navy, paper),
    ).toBe("");
  });
});

describe("the image quote and the column title (BACKLOG-0546)", () => {
  it("a quote takes the band behind its words only with the gradient shape, floored to AA", () => {
    expect(quoteScrimStyle(null, "#1F2E4D")).toBe("");
    expect(quoteScrimStyle("full", "#1F2E4D")).toBe("");
    const css = quoteScrimStyle("gradient", "#1F2E4D");
    const floor = heroScrimFloor("#1F2E4D", "#ffffff");
    expect(
      contrastRatio("#ffffff", overWhite("#1F2E4D", floor)),
    ).toBeGreaterThanOrEqual(4.5);
    expect(css).toContain(`#1F2E4D ${floor}%`);
    expect(css).toContain("--tlr-quote-pad:");
    expect(css).toContain("calc(var(--tlr-quote-pad) - 1.5rem)");
    expect(quoteScrimStyle("gradient", "red}x{")).toBe("");
  });

  it("drops the in-column title only when set to false", () => {
    expect(heroColumnTitleStyle(null)).toBe("");
    expect(heroColumnTitleStyle(true)).toBe("");
    expect(heroColumnTitleStyle(false)).toContain(".tlr-hero-column-title,");
    expect(heroColumnTitleStyle(false)).toContain(
      ".tlr-hero-column-subtitle{display:none}",
    );
  });

  it("without the title, the column clears the docked band before its air (BACKLOG-0566, H4)", () => {
    expect(heroColumnTitleStyle(false)).toContain(
      ":root .tlr-hero-content{padding-top:calc(var(--tlr-bar-h,50px) + 2rem)}",
    );
    expect(heroColumnTitleStyle(null)).not.toContain("padding-top");
  });

  it("an unset site prints exactly what it printed before", () => {
    const theme = brandTheme(TAILOR_BRAND_DEFAULTS);
    expect(
      chromeStyle({ hero_column_title: null }, theme.quoteOverlay, theme),
    ).toBe(chromeStyle({}, theme.quoteOverlay));
  });
});

describe("the drop cap switch (BACKLOG-0549)", () => {
  it("prints the reset only when set to false; unset prints what it printed before", () => {
    expect(dropCapStyle(null)).toBe("");
    expect(dropCapStyle(true)).toBe("");
    expect(dropCapStyle(false)).toContain(
      ".tlr-section--lead>p:first-of-type::first-letter{float:none",
    );
    const theme = brandTheme(TAILOR_BRAND_DEFAULTS);
    expect(chromeStyle({ drop_cap: null }, theme.quoteOverlay, theme)).toBe(
      chromeStyle({}, theme.quoteOverlay),
    );
  });
});

describe("heading alignment (BACKLOG-0554)", () => {
  it("prints the left rule only for 'left'; unset prints what it printed before", () => {
    expect(headingAlignStyle(null)).toBe("");
    expect(headingAlignStyle("right")).toBe("");
    expect(headingAlignStyle("left")).toContain(".tlr-section>h2");
    expect(headingAlignStyle("left")).toContain("justify-content:flex-start");
    // One heading style: every section-level title on the one token (BACKLOG-0570).
    expect(headingAlignStyle("left")).toContain(
      "{text-align:left;font-size:var(--tlr-h2-size)}",
    );
    // One content edge (GW1): text sections and the Learn-more grid on the column's left edge.
    expect(headingAlignStyle("left")).toContain(
      ":root main :is(.tlr-page-card-grid,.tlr-page-card-grid-title){margin-inline:0}",
    );
    // One column of pointers at the right edge, not one trailing each ragged question.
    expect(headingAlignStyle("left")).toContain(
      ".tlr-faq .tlr-disclosure-pointer{margin-inline-start:auto}",
    );
    const theme = brandTheme(TAILOR_BRAND_DEFAULTS);
    expect(
      chromeStyle({ heading_align: null }, theme.quoteOverlay, theme),
    ).toBe(chromeStyle({}, theme.quoteOverlay));
  });
});
