import { describe, expect, it } from "vitest";

import { wordmarkStyle } from "./wordmark-style";

describe("wordmarkStyle (BACKLOG-0101)", () => {
  it("says nothing when neither value is set, so an unset site renders as before (PP-8)", () => {
    expect(wordmarkStyle(null, null)).toBe("");
    expect(wordmarkStyle(undefined, undefined)).toBe("");
  });

  it("styles the NAME on all three hosts, never the sub-line or the Workbench crumb", () => {
    const css = wordmarkStyle("uppercase", null);
    expect(css).toContain(".tlr-lockup__name");
    expect(css).toContain(".tlr-site-name-text:not(.tlr-lockup):not(.tlr-site-crumb-title)");
    expect(css).toContain(".tlr-hero__name:not(.tlr-lockup)");
    expect(css).not.toContain("__sub");
    expect(css.endsWith("{text-transform:uppercase}")).toBe(true);
  });

  it("prints tracking in em, rounded, with no float tail", () => {
    expect(wordmarkStyle(null, 0.08000000000000002)).toMatch(/\{letter-spacing:0\.08em\}$/);
    expect(wordmarkStyle("lowercase", -0.02)).toMatch(/\{text-transform:lowercase;letter-spacing:-0\.02em\}$/);
  });

  it("drops anything outside the two shapes — it lands in an inline <style>", () => {
    expect(wordmarkStyle("red}body{display:none", null)).toBe("");
    expect(wordmarkStyle(null, 1)).toBe("");
    expect(wordmarkStyle(null, Number.NaN)).toBe("");
    expect(wordmarkStyle(null, -0.06)).toBe("");
  });
});
