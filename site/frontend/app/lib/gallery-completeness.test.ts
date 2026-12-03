import { describe, expect, it } from "vitest";

import {
  galleryNameError,
  galleryRowsToBindings,
  isCompleteGalleryItem,
  isNamedGalleryRow,
  type GalleryCompletenessRow,
  type GalleryItemCompletenessRow,
} from "./gallery-completeness";

// A complete item; each test negates exactly one field so a pass can only come from the
// field under test.
function item(over: Partial<GalleryItemCompletenessRow> = {}): GalleryItemCompletenessRow {
  return {
    media_id: "11111111-1111-1111-1111-111111111111",
    alt: "A team photo from the summit",
    caption: "",
    keywords: [],
    href: "",
    credit: "",
    ...over,
  };
}

// A complete gallery — a real name, one complete item.
function gallery(over: Partial<GalleryCompletenessRow> = {}): GalleryCompletenessRow {
  return {
    name: "event-recap",
    title: "Summit 2025",
    layout: "slide",
    lightbox: true,
    items: [item()],
    ...over,
  };
}

describe("isCompleteGalleryItem", () => {
  it("keeps an item with both a media reference and alt text", () => {
    expect(isCompleteGalleryItem(item())).toBe(true);
  });

  it("drops an item with no media_id — the freshly-seeded EMPTY_ITEM shape", () => {
    expect(isCompleteGalleryItem(item({ media_id: "" }))).toBe(false);
  });

  it("drops an item with no alt — the state right after '+Images' picks one, before the author fills it in", () => {
    expect(isCompleteGalleryItem(item({ alt: "" }))).toBe(false);
  });

  it("drops an item whose alt is only whitespace", () => {
    expect(isCompleteGalleryItem(item({ alt: "   " }))).toBe(false);
  });
});

describe("isNamedGalleryRow", () => {
  it("keeps a gallery with a name", () => {
    expect(isNamedGalleryRow(gallery())).toBe(true);
  });

  it("drops a gallery with an empty name — the state right after '+Gallery', before the author types one", () => {
    expect(isNamedGalleryRow(gallery({ name: "" }))).toBe(false);
  });

  it("drops a gallery whose name is only whitespace", () => {
    expect(isNamedGalleryRow(gallery({ name: "   " }))).toBe(false);
  });

  // The 422 bug (2026-08-21): John typed "Partners" into an existing gallery's name field
  // and got the raw backend error verbatim. `isNamedGalleryRow` didn't check shape at all —
  // only presence — so a mistyped name sailed past this filter and reached the backend.
  describe("shape (the second 2026-08-21 regression — presence alone isn't enough)", () => {
    it("drops a capitalized name — the exact reported repro ('Partners')", () => {
      expect(isNamedGalleryRow(gallery({ name: "Partners" }))).toBe(false);
    });

    it("drops any capitalized name, not just the one example ('Test')", () => {
      expect(isNamedGalleryRow(gallery({ name: "Test" }))).toBe(false);
    });

    it("drops a name with a space", () => {
      expect(isNamedGalleryRow(gallery({ name: "our partners" }))).toBe(false);
    });

    it("drops a name starting with a hyphen", () => {
      expect(isNamedGalleryRow(gallery({ name: "-partners" }))).toBe(false);
    });

    it("keeps a valid lowercase-hyphenated name", () => {
      expect(isNamedGalleryRow(gallery({ name: "partners" }))).toBe(true);
    });

    it("trims before checking shape — trailing whitespace around an otherwise-valid name is fine", () => {
      expect(isNamedGalleryRow(gallery({ name: "  partners  " }))).toBe(true);
    });
  });
});

describe("galleryNameError", () => {
  it("is silent for an empty name — that's the separate 'Name required' flag, not this one", () => {
    expect(galleryNameError("")).toBeUndefined();
    expect(galleryNameError("   ")).toBeUndefined();
  });

  it("is silent for a valid slug-shaped name", () => {
    expect(galleryNameError("event-recap")).toBeUndefined();
    expect(galleryNameError("partners")).toBeUndefined();
  });

  it("flags a capitalized name — the exact reported repro", () => {
    expect(galleryNameError("Partners")).toMatch(/lowercase/i);
  });

  it("flags a name with a space", () => {
    expect(galleryNameError("our partners")).toMatch(/lowercase/i);
  });

  it("does NOT flag a gallery name as a reserved word — unlike a page slug, a gallery name has no RESERVED_SLUGS list (it's a template-token key, not a URL route)", () => {
    // "home" and "api" are reserved for PAGE slugs (reserved-slugs.ts) but are perfectly
    // valid, shape-conforming gallery names — galleryNameError must not import that rule.
    expect(galleryNameError("home")).toBeUndefined();
    expect(galleryNameError("api")).toBeUndefined();
  });
});

describe("galleryRowsToBindings", () => {
  it("keeps a fully complete gallery", () => {
    const out = galleryRowsToBindings([gallery()]);
    expect(out).toHaveLength(1);
    expect(out[0].name).toBe("event-recap");
    expect((out[0].items as unknown[]).length).toBe(1);
  });

  describe("the regression this module exists for (2026-08-21)", () => {
    // Reproduced live: add a gallery via "+Gallery" (seeded name: ""), add an image via
    // "+Images", fill in its alt text. The gallery row is now `{ name: "", title: "",
    // items: [{ media_id: "<real>", alt: "<real>", ... }] }` — every field an author can
    // see and touch is filled in EXCEPT the one field ("Gallery N name") that only ever
    // showed a placeholder, never a seeded value. Confirmed against a real backend that
    // this produces `{"galleries":[]}` on every autosave, with a "Saved" toast every time.
    it("drops a gallery with a complete item but no name — the exact silent-loss shape", () => {
      const row = gallery({ name: "" });
      expect(row.items[0]).toEqual(item()); // the item itself is genuinely complete
      expect(galleryRowsToBindings([row])).toEqual([]);
    });

    it("does NOT drop it for lack of a complete item — isolates the name as the cause", () => {
      // Same row, name restored: proves the ONLY reason the row above was dropped is the
      // empty name, not some other field also being incomplete.
      expect(galleryRowsToBindings([gallery({ name: "event-recap" })])).toHaveLength(1);
    });
  });

  it("drops a named gallery with no complete items (item added, alt not yet filled in)", () => {
    const row = gallery({ items: [item({ alt: "" })] });
    expect(galleryRowsToBindings([row])).toEqual([]);
  });

  it("drops a freshly-added, fully empty gallery (name '', no items)", () => {
    const row = gallery({ name: "", items: [] });
    expect(galleryRowsToBindings([row])).toEqual([]);
  });

  it("prunes an incomplete item out of an otherwise-complete gallery, keeping the complete ones", () => {
    const row = gallery({ items: [item(), item({ alt: "" }), item({ media_id: "" })] });
    const out = galleryRowsToBindings([row]);
    expect(out).toHaveLength(1);
    expect((out[0].items as unknown[]).length).toBe(1);
  });

  it("normalizes blank optional fields to omitted rather than empty-string", () => {
    const out = galleryRowsToBindings([gallery({ title: "  " })]);
    expect(out[0].title).toBeUndefined();
  });

  it("trims and drops empty keywords", () => {
    const out = galleryRowsToBindings([
      gallery({ items: [item({ keywords: [" one ", "", "  "] })] }),
    ]);
    const outItems = out[0].items as Array<{ keywords?: string[] }>;
    expect(outItems[0].keywords).toEqual(["one"]);
  });

  it("keeps independent galleries independently — one incomplete row never sinks another", () => {
    const complete = gallery({ name: "complete-one" });
    const incomplete = gallery({ name: "" });
    const out = galleryRowsToBindings([complete, incomplete]);
    expect(out).toHaveLength(1);
    expect(out[0].name).toBe("complete-one");
  });

  describe("the shape regression this module exists for (2026-08-21, second bug of the day)", () => {
    // Reproduced live against bloom-v0931: John typed "Partners" over an existing gallery's
    // name. Because `isNamedGalleryRow` checked only presence, the row survived this filter
    // and reached the backend, which 422d the WHOLE array — `Save failed (HTTP 422).
    // (galleries.1.name: String should match pattern '^[a-z0-9][a-z0-9-]*$')`, shown
    // verbatim. Confirmed against a real backend via /api/site-settings: a second image
    // added to a DIFFERENT, validly-named gallery ("event-recap") in the SAME PUT did not
    // persist either, until the malformed sibling's name was corrected — not a second,
    // independent defect, just this one's blast radius (galleries save as one array in one
    // PUT). This block is the regression test for both halves: the malformed row is pruned,
    // and a valid sibling saves regardless.
    it("drops a shape-invalid name — the exact reported repro", () => {
      expect(galleryRowsToBindings([gallery({ name: "Partners" })])).toEqual([]);
    });

    it("keeps a valid sibling gallery even while another row in the same array is shape-invalid", () => {
      const valid = gallery({ name: "event-recap" });
      const malformed = gallery({ name: "Partners" });
      const out = galleryRowsToBindings([valid, malformed]);
      expect(out).toHaveLength(1);
      expect(out[0].name).toBe("event-recap");
    });

    it("saves once the malformed name is corrected to a valid shape — proves the drop is shape-specific, not permanent", () => {
      expect(galleryRowsToBindings([gallery({ name: "partners" })])).toHaveLength(1);
    });
  });
});
