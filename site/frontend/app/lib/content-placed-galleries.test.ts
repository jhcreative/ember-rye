import { describe, expect, it } from "vitest";

import { galleriesPlacedInContent } from "./content-placed-galleries";

const binding = (name: string, items = 1) => ({
  name,
  items: Array.from({ length: items }, () => ({ media_id: `m-${name}` })),
});

describe("galleriesPlacedInContent — blocks mode", () => {
  it("counts a binding an Image block names", () => {
    const placed = galleriesPlacedInContent(
      "blocks",
      "",
      [{ type: "image", gallery_name: "event-recap" }],
      [binding("event-recap")],
    );
    expect([...placed]).toEqual(["event-recap"]);
  });

  it("does NOT count a binding nothing references", () => {
    const placed = galleriesPlacedInContent("blocks", "", [{ type: "section" }], [binding("studio")]);
    expect(placed.size).toBe(0);
  });

  it("finds a reference NESTED inside a section's children", () => {
    const placed = galleriesPlacedInContent(
      "blocks",
      "",
      [{ type: "section", children: [{ type: "image", gallery_name: "studio" }] }],
      [binding("studio")],
    );
    expect([...placed]).toEqual(["studio"]);
  });

  // The defect the extraction fixed. The previous implementation tested
  // `JSON.stringify(blocks).includes('"gallery_name":"hero"')`, and that string is a PREFIX
  // of the serialized `hero-2` reference — so placing `hero-2` reported `hero` as placed
  // too, and the Galleries filter showed a gallery that is nowhere on the page.
  it("does not treat a binding as placed because a LONGER name starting with it is", () => {
    const placed = galleriesPlacedInContent(
      "blocks",
      "",
      [{ type: "image", gallery_name: "hero-2" }],
      [binding("hero"), binding("hero-2")],
    );
    expect([...placed]).toEqual(["hero-2"]);
  });

  it("ignores a reference to a binding that does not exist", () => {
    const placed = galleriesPlacedInContent(
      "blocks",
      "",
      [{ type: "image", gallery_name: "deleted" }],
      [binding("studio")],
    );
    expect(placed.size).toBe(0);
  });

  it("excludes an EMPTY binding — core renders nothing for it (PQ-5)", () => {
    const placed = galleriesPlacedInContent(
      "blocks",
      "",
      [{ type: "image", gallery_name: "studio" }],
      [binding("studio", 0)],
    );
    expect(placed.size).toBe(0);
  });
});

describe("galleriesPlacedInContent — code mode", () => {
  // BIND-01 (2026-08-17): `expandGalleries` places a binding ONLY at its explicit
  // {{gallery.NAME}} token now — the old auto-append-if-unplaced fallback (ADR-0021
  // Decision 6) is retired, since galleries are the full site registry and auto-appending
  // every one a page doesn't reference would leak every other page's galleries in too. Code
  // mode answers the same way blocks mode does: a token scan, over html instead of blocks.
  it("counts a binding its html names by token", () => {
    const placed = galleriesPlacedInContent(
      "code",
      "<p>Recap</p>{{gallery.a}}",
      [],
      [binding("a"), binding("b")],
    );
    expect([...placed]).toEqual(["a"]);
  });

  it("does NOT count a binding nothing tokens", () => {
    const placed = galleriesPlacedInContent("code", "<p>No gallery here.</p>", [], [binding("a")]);
    expect(placed.size).toBe(0);
  });

  it("still excludes empty bindings even when tokened", () => {
    const placed = galleriesPlacedInContent(
      "code",
      "{{gallery.a}}{{gallery.empty}}",
      [],
      [binding("a"), binding("empty", 0)],
    );
    expect([...placed]).toEqual(["a"]);
  });
});

describe("galleriesPlacedInContent — degenerate input", () => {
  it("returns empty for a page with no bindings", () => {
    expect(
      galleriesPlacedInContent("blocks", "", [{ type: "image", gallery_name: "x" }], []).size,
    ).toBe(0);
    expect(galleriesPlacedInContent("blocks", "", [], null).size).toBe(0);
    expect(galleriesPlacedInContent(null, null, null, undefined).size).toBe(0);
  });

  it("ignores an unnamed binding (a half-added gallery row)", () => {
    const placed = galleriesPlacedInContent("code", "{{gallery.}}", [], [{ name: "", items: [{}] }]);
    expect(placed.size).toBe(0);
  });
});
