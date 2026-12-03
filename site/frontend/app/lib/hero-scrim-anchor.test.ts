import { describe, expect, it } from "vitest";

import { heroScrimStyle } from "./hero-scrim";
import { enhanceHeroScrimAnchor, isGradientScrim, scrimCentre } from "./hero-scrim-anchor";

const rect = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height }) as DOMRect;

describe("the gradient scrim's centre is the wordmark's (John 2026-12-02)", () => {
  it("is the centre of the lockup box, relative to the photograph", () => {
    expect(scrimCentre(rect(0, 0, 1440, 900), rect(619, 172, 204, 48))).toBe(
      "721px 196px",
    );
  });

  it("follows the photograph's own offset", () => {
    expect(scrimCentre(rect(0, -20, 390, 844), rect(123, 108, 145, 34))).toBe(
      "196px 145px",
    );
  });

  it("says nothing for a lockup that is not rendered", () => {
    expect(scrimCentre(rect(0, 0, 1440, 900), rect(0, 0, 0, 0))).toBeNull();
  });
});

// Only a gradient site's scrim reads the centre, so only there does the enhancer measure and bind
// (Cesar's review, 2026-12-02). The test reads the stylesheet heroScrimStyle really prints.
describe("the anchor runs only on a gradient site", () => {
  const navy = "#1F2E4D";
  const paper = "#FFFFFF";
  const scrimOf = (css: string) => css.match(/--tlr-hero-scrim:([^}]*)\}/)?.[1] ?? "";

  it("recognises the gradient's oval and nothing else", () => {
    expect(isGradientScrim(scrimOf(heroScrimStyle("gradient", 60, navy, paper)))).toBe(true);
    expect(isGradientScrim(scrimOf(heroScrimStyle("full", 60, navy, paper)))).toBe(false);
    expect(isGradientScrim(scrimOf(heroScrimStyle(null, null, navy, paper)))).toBe(false);
  });

  it("binds nothing and measures nothing when the computed scrim is not the oval", () => {
    let measured = 0;
    let listened = 0;
    const doc = {
      defaultView: { getComputedStyle: () => ({ getPropertyValue: () => "color-mix(in srgb, #1f2e4d 70%, transparent)" }) },
      documentElement: {},
      querySelectorAll: () => {
        measured += 1;
        return [];
      },
    } as unknown as Document;
    const add = globalThis.addEventListener;
    globalThis.addEventListener = (() => {
      listened += 1;
    }) as typeof globalThis.addEventListener;
    try {
      enhanceHeroScrimAnchor(doc)();
    } finally {
      globalThis.addEventListener = add;
    }
    expect([measured, listened]).toEqual([0, 0]);
  });
});
