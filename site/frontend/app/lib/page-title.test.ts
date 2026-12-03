import { describe, expect, it } from "vitest";

import { pageTitle, titleTail } from "./page-title";

// BACKLOG-0270 — the <title> tail. The site's NAME ("Rockstar Topical Botanical Blends") is
// sized for the header lockup; the optional title suffix ("Rockstar Blends") replaces it in
// <title> only. Unset or blank must leave every title byte-identical to what it was.

const root = (data: Record<string, unknown>) => [{ id: "root", data }];
const NAME = "Rockstar Topical Botanical Blends";

describe("pageTitle", () => {
  it("ends with the site name when no suffix is set (unchanged behaviour)", () => {
    expect(pageTitle("The Materia", root({ siteName: NAME }))).toBe(`The Materia • ${NAME}`);
    expect(pageTitle("The Materia", root({ siteName: NAME, titleSuffix: null }))).toBe(
      `The Materia • ${NAME}`,
    );
  });

  // Blank is "unset" typed badly. Without the trim every tab would read "The Materia • ".
  it("treats a blank suffix as unset", () => {
    expect(pageTitle("The Materia", root({ siteName: NAME, titleSuffix: "" }))).toBe(
      `The Materia • ${NAME}`,
    );
    expect(pageTitle("The Materia", root({ siteName: NAME, titleSuffix: "   " }))).toBe(
      `The Materia • ${NAME}`,
    );
  });

  it("ends with the suffix, trimmed, when one is set", () => {
    expect(
      pageTitle("The Materia", root({ siteName: NAME, titleSuffix: "  Rockstar Blends " })),
    ).toBe("The Materia • Rockstar Blends");
  });

  it("is the tail alone at the site root (no page title)", () => {
    expect(pageTitle(null, root({ siteName: NAME }))).toBe(NAME);
    expect(pageTitle("  ", root({ siteName: NAME, titleSuffix: "Rockstar Blends" }))).toBe(
      "Rockstar Blends",
    );
  });

  it("keeps the Tailor fallback when the root match is absent", () => {
    expect(pageTitle("About", [undefined])).toBe("About • Tailor");
  });
});

describe("titleTail", () => {
  // root.tsx's own meta() (the bare site-root <title>) reads this, so the two cannot disagree.
  it("prefers the suffix, else the name, else Tailor", () => {
    expect(titleTail({ siteName: NAME, titleSuffix: "Rockstar Blends" })).toBe("Rockstar Blends");
    expect(titleTail({ siteName: NAME, titleSuffix: " " })).toBe(NAME);
    expect(titleTail({ siteName: NAME })).toBe(NAME);
    expect(titleTail(undefined)).toBe("Tailor");
  });

  // Byte-for-byte: before 0270 an empty siteName produced "" (the `??` fallback), not "Tailor".
  it("keeps today's empty-name behaviour exactly", () => {
    expect(titleTail({ siteName: "" })).toBe("");
  });
});
