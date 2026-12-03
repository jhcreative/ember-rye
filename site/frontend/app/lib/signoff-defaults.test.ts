// John's three rulings from Ember & Rye's sign-off walk (2026-12-02), held in the stylesheets they
// changed. Each line is a default every site sees; each has a line in docs/releases/v1.1.10.md.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(join(__dirname, rel), "utf8");
const ruleOf = (css: string, selector: string) => {
  const at = css.indexOf(`${selector} {`);
  expect(at, `no rule for ${selector}`).toBeGreaterThanOrEqual(0);
  return css.slice(at, css.indexOf("}", at));
};

describe("the sign-off's three defaults (BACKLOG-0556)", () => {
  it("T1: a product title wears the display face, like every page title", () => {
    const rule = ruleOf(
      read("../../../../modules/ecom/frontend-react/sellable.scss"),
      ".tlr-page-column:has(.tlr-sellable__offer) > .tlr-page-title-display",
    );
    expect(rule).toContain("font-family: var(--tlr-font-display");
    expect(rule).not.toContain("--tlr-font-body");
  });

  it("T1: and on its card, in the grid and in a feed (Jony's second walk)", () => {
    const rule = ruleOf(read("../app.scss"), "\n.tlr-feed-name--product"); // not the :hover rule
    expect(rule).toContain("font-family: var(--tlr-font-display");
    expect(rule).not.toContain("--tlr-font-body");
  });

  it("C2: the cart count is the body face with tabular figures", () => {
    const rule = ruleOf(
      read("../../../../modules/ecom/frontend-react/cart.scss"),
      ".tlr-cart-button__count",
    );
    expect(rule).toContain("font-family: var(--tlr-font-body");
    expect(rule).toContain("font-variant-numeric: tabular-nums");
  });

  it("X7: the hero cue drops once, 8 to 16px, and never spins", () => {
    const css = read("../components/hero/hero-shell.scss");
    const use = ruleOf(css, ".tlr-hero__compass");
    expect(use).toMatch(/animation: tlr-hero-cue-drop \d+ms \d+ms 1 /);
    expect(css).not.toContain("@keyframes tlr-hero-compass");
    const drop = css.slice(css.indexOf("@keyframes tlr-hero-cue-drop"));
    const px = Number(drop.match(/translateY\((\d+)px\)/)?.[1]);
    expect(px).toBeGreaterThanOrEqual(8);
    expect(px).toBeLessThanOrEqual(16);
    expect(drop.slice(0, drop.indexOf("\n}\n"))).not.toContain("rotate");
  });
});

describe("44px targets on the phone nav and the sliders (BACKLOG-0560)", () => {
  const app = read("../app.scss");

  it("X8: one nav toggle, 44px square, on the header and the hero alike", () => {
    const rule = ruleOf(app, ".tlr-nav-toggle");
    expect(rule).toContain("inline-size: 44px");
    expect(rule).toContain("block-size: 44px");
    const hero = ruleOf(
      read("../components/hero/hero-shell.scss"),
      ".tlr-hero .tlr-nav-toggle",
    );
    expect(hero).not.toContain("border: 0");
    expect(hero).not.toContain("background:");
  });

  it("H3: a slider arrow is 44px to hit, and sits outside the track where the column has room", () => {
    const hit = ruleOf(app, ".tlr-slider-arrow::after");
    expect(hit).toContain("min-width: 44px");
    expect(hit).toContain("min-height: 44px");
    expect(app).toMatch(/@media \(min-width: \$slider-arrows-out-min\)/);
  });
});

describe("a rail that fits is not a slider (BACKLOG-0562)", () => {
  it("V3: two to five feed cards share the row once each can be 14rem wide", () => {
    const app = read("../app.scss");
    expect(app).toContain(".tlr-slider:has(> .tlr-feed-scroll)");
    expect(app).toMatch(/\$feed-fit-5: 5 \* 14rem \+ 4 \* \$tlr-space-4;/);
    expect(app).toContain("grid-auto-columns: minmax(0, 1fr);");
  });
});

describe("the blog: a lead card, one measure in a post (BACKLOG-0564)", () => {
  it("BL1: when the site chose it (0577), the newest post spans the row on page 1", () => {
    const tsx = read("../../../../modules/blog/frontend-react/BlogIndex.tsx");
    // No lead class unless the setting is on (unset is today's index); page 1 only.
    expect(tsx).toContain("className={lead && i === 0 ? styles.lead : undefined}");
    expect(tsx).toContain("lead={leadsWithCard(leadCardSetting, currentPage)}");
    // The lead's ladder reaches 1600w, the 560px slot at 2x; a crop stops at 900w.
    expect(tsx).toContain("const LEAD_WIDTHS = VIDEO_COVER_WIDTHS;");
    const scss = read(
      "../../../../modules/blog/frontend-react/BlogIndex.module.scss",
    );
    expect(scss).toMatch(/\.lead \{\s*grid-column: 1 \/ -1;/);
  });

  it("PO1: a picture section in a post keeps the reading measure", () => {
    const rule = ruleOf(
      read("../../../../modules/blog/frontend-react/blog-post.scss"),
      ".tlr-post:not(.tlr-post--image-led) .tlr-section--has-image",
    );
    expect(rule).toContain("max-width: $tlr-measure");
  });
});

describe("Jony's second walk (BACKLOG-0569)", () => {
  const app = () => read("../app.scss");

  it("X2: every focused element on a dark surface takes the ring colour, links included", () => {
    expect(app()).toMatch(
      /:is\(\.tlr-hero, \.tlr-site-footer, \.tlr-quote\[data-bg="primary"\], \.tlr-quote\[data-bg="image"\]\)\s*:focus-visible \{\s*outline-color: var\(--tlr-color-focus-ring/,
    );
  });

  it("G1: a gallery's box grows by the arrows' room where they sit outside it", () => {
    // The rule holds `#{…}`, so it is matched whole rather than sliced at its first brace.
    expect(app()).toContain(
      ".tlr-gallery:has(.tlr-slider-arrow) {\n    padding-inline: calc(#{$tlr-slider-arrow-size} + 12px);\n" +
        "    margin-inline: calc(-1 * #{$tlr-slider-arrow-size} - 12px);",
    );
  });

  it("the slider arrow is drawn at 44px (BACKLOG-0570)", () => {
    expect(app()).toContain("$tlr-slider-arrow-size: 44px;");
    expect(app()).toMatch(
      /\.tlr-slider-arrow \{[^}]*width: \$tlr-slider-arrow-size;/,
    );
  });

  it("L1: at desktop the lightbox photograph leaves a gutter for its controls", () => {
    expect(app()).toMatch(
      /\.tlr-gallery-zoom-image \{\s*max-width: calc\(100dvw - 2 \* \(3rem \+ 2 \* #\{\$tlr-space-4\}\)\);/,
    );
  });
});

describe("one H2 scale (BACKLOG-0570)", () => {
  it("every h2 reads the --tlr-h2-size token, declared once on :root", () => {
    const app = read("../app.scss");
    expect(app).toContain("--tlr-h2-size: #{$tlr-font-size-h2};");
    expect(ruleOf(app, "\nh2")).toContain("font-size: var(--tlr-h2-size)");
  });
});
