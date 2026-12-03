// BACKLOG-0511 — the footer photograph's inline rule (lib/footer-image.ts, lib/chrome-style.ts).
import { describe, expect, it } from "vitest";

import { chromeStyle } from "./chrome-style";
import { contrastRatio, TAILOR_BRAND_DEFAULTS, brandTheme } from "./contrast";
import {
  FOOTER_SCRIM_FLOOR,
  footerImageId,
  footerImageStyle,
  footerScrimPercent,
} from "./footer-image";
import { wordmarkStyle } from "./wordmark-style";

const ID = "3f2c8a8e-5b1d-4c47-9a0e-2f9f7d1c6b10";
const OVERLAY = brandTheme(TAILOR_BRAND_DEFAULTS).quoteOverlay;

function overWhite(hex: string, pct: number): string {
  const a = pct / 100;
  const ch = (i: number) =>
    Math.round(a * parseInt(hex.slice(i, i + 2), 16) + (1 - a) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${ch(1)}${ch(3)}${ch(5)}`;
}

describe("no footer image is today's chrome, byte for byte", () => {
  it.each([null, undefined, ""])("%s prints nothing", (id) => {
    expect(footerImageStyle(id, OVERLAY)).toBe("");
  });
  it("chromeStyle is exactly the wordmark rule when no footer image is set", () => {
    for (const s of [
      null,
      {},
      { wordmark_case: "uppercase", wordmark_tracking_em: 0.05 },
    ]) {
      expect(chromeStyle(s, OVERLAY)).toBe(
        wordmarkStyle(
          s?.wordmark_case as string | undefined,
          s?.wordmark_tracking_em as number | undefined,
        ),
      );
    }
  });
});

describe("the id reaches a CSS url() only as a uuid", () => {
  it.each([
    'x");}body{display:none}',
    "../../etc/passwd",
    "javascript:alert(1)",
    `${ID}"`,
    `${ID} `,
  ])("%s is dropped, not escaped", (bad) => {
    expect(footerImageId(bad)).toBeNull();
    expect(footerImageStyle(bad, OVERLAY)).toBe("");
  });
});

describe("a set footer image", () => {
  const css = footerImageStyle(ID, OVERLAY);
  it("asks for a rendition at each compose breakpoint, never the original", () => {
    expect(css).toContain(`url("/api/media/${ID}?w=600")`);
    expect(css).toContain(
      `@media (min-width:600px){.tlr-site-footer{--tlr-footer-image:url("/api/media/${ID}?w=900")}}`,
    );
    expect(css).toContain(
      `@media (min-width:901px){.tlr-site-footer{--tlr-footer-image:url("/api/media/${ID}?w=1600")}}`,
    );
    expect(
      css.match(/url\("[^"]*"\)/g)?.every((u) => /\?w=\d+"\)$/.test(u)),
    ).toBe(true);
  });
  it("turns the footer text white over the quote scrim's colour", () => {
    expect(css).toContain("--tlr-footer-text:#fff");
    expect(css).toContain("--tlr-footer-ground:var(--tlr-quote-overlay)");
    expect(css).toContain(`--tlr-footer-scrim:${footerScrimPercent(OVERLAY)}%`);
  });
});

describe("the scrim keeps white text at AA over any photograph", () => {
  // Every overlay the theme can hand the footer: a primary white reads on (fillPasses), or the
  // accessible blue. Sampled across the dark half of the cube.
  const overlays = [
    "#1E2A38",
    "#3D2A6E",
    "#000000",
    "#0066CC",
    "#595959",
    "#7A1F1F",
    "#14532D",
    "#6B21A8",
  ];
  it.each(overlays)(
    "%s: white over the scrim over a white pixel is at least 4.5:1",
    (o) => {
      const pct = footerScrimPercent(o);
      expect(pct).toBeGreaterThanOrEqual(FOOTER_SCRIM_FLOOR);
      expect(
        contrastRatio("#ffffff", overWhite(o, pct)),
      ).toBeGreaterThanOrEqual(4.5);
      // The least that does it: one step weaker would not (unless the floor already holds).
      if (pct > FOOTER_SCRIM_FLOOR)
        expect(contrastRatio("#ffffff", overWhite(o, pct - 1))).toBeLessThan(
          4.6,
        );
    },
  );
  it("the house default is the quote's strength or near it", () => {
    expect(footerScrimPercent(OVERLAY)).toBeLessThanOrEqual(70);
  });
  it("a malformed overlay gets the full scrim, never a guess", () => {
    expect(footerScrimPercent("navy")).toBe(100);
  });
});
