import { describe, it, expect } from "vitest";

import { slugify } from "./slugify";

describe("slugify (BLOCKS-09)", () => {
  it("lowercases and hyphenates words", () => {
    expect(slugify("Getting Started")).toBe("getting-started");
  });

  it("folds diacritics (NFKD)", () => {
    expect(slugify("Café René")).toBe("cafe-rene");
  });

  it("collapses runs of non-alphanumerics to one hyphen and trims", () => {
    expect(slugify("  Pricing & Plans!!  ")).toBe("pricing-plans");
  });

  it("produces an attribute-safe [a-z0-9-] charset", () => {
    expect(slugify("100% Guaranteed?")).toMatch(/^[a-z0-9-]+$/);
  });

  it("falls back to 'section' for empty / symbol-only text", () => {
    expect(slugify("")).toBe("section");
    expect(slugify("🎉🎉")).toBe("section");
    expect(slugify("   ")).toBe("section");
  });

  it("caps length and leaves no trailing hyphen", () => {
    const out = slugify("a".repeat(80) + " tail");
    expect(out.length).toBeLessThanOrEqual(60);
    expect(out.endsWith("-")).toBe(false);
  });
});
