// BACKLOG-0577 — the link colour is a site setting. Unset: the stylesheet's accessible blue, and the
// runtime <style> says nothing about links. "brand": the brand primary where it reads as text on the
// ground, else the same blue (contrast.ts). Also BACKLOG-0553 X6.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { chromeStyle, linkColorStyle } from "./chrome-style";
import { brandTheme, TAILOR_BRAND_DEFAULTS } from "./contrast";

const BLUE = "#0066cc";
const read = (rel: string) => readFileSync(join(__dirname, rel), "utf8");

describe("link colour as a site setting (BACKLOG-0577)", () => {
  it("unset: no link rule is printed, and the stylesheet's :root carries the blue", () => {
    const theme = brandTheme(TAILOR_BRAND_DEFAULTS);
    expect(linkColorStyle(null, theme.linkColor)).toBe("");
    expect(linkColorStyle(undefined, theme.linkColor)).toBe("");
    expect(chromeStyle({}, theme.quoteOverlay, theme)).not.toContain("--tlr-color-link");
    expect(read("../app.scss")).toContain("\n  --tlr-color-link: #{$tlr-color-link};\n");
    // The theme block prints the button link colour, never the content link colour.
    expect(read("../root.tsx")).not.toContain("--tlr-color-link:${theme.linkColor}");
  });

  it("brand, passing AA on the ground: links take the brand primary", () => {
    const theme = brandTheme({ ...TAILOR_BRAND_DEFAULTS, primary: "#7A2E1C", background: "#F7F4ED" });
    expect(theme.linkColor).toBe("#7A2E1C");
    expect(chromeStyle({ link_color: "brand" }, theme.quoteOverlay, theme)).toContain(
      "html:root{--tlr-color-link:#7A2E1C}",
    );
  });

  it("brand, failing AA on the ground: links fall back to the blue", () => {
    const theme = brandTheme({ ...TAILOR_BRAND_DEFAULTS, primary: "#E8C872", background: "#F7F4ED" });
    expect(theme.linkColor).toBe(BLUE);
    expect(linkColorStyle("brand", theme.linkColor)).toBe(`html:root{--tlr-color-link:${BLUE}}`);
  });

  it("an unknown value prints nothing", () => {
    expect(linkColorStyle("#ff0000", "#7A2E1C")).toBe("");
  });
});
