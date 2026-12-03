import { describe, expect, it } from "vitest";

import { galleryRowsToBindings, type GalleryCompletenessRow } from "./gallery-completeness";
import { gallerySaveAck, storedGalleryRows } from "./gallery-save-ack";

const MEDIA = "11111111-1111-1111-1111-111111111111";

function row(over: Partial<GalleryCompletenessRow> = {}): GalleryCompletenessRow {
  return {
    name: "event-recap",
    title: "Summit 2025",
    layout: "slide",
    lightbox: true,
    items: [
      { media_id: MEDIA, alt: "A team photo", caption: "", keywords: [], href: "", credit: "" },
    ],
    ...over,
  };
}

function noAlt(n: number) {
  return Array.from({ length: n }, () => ({
    media_id: MEDIA,
    alt: "",
    caption: "",
    keywords: [],
    href: "",
    credit: "",
  }));
}

function ack(screen: GalleryCompletenessRow[], before: GalleryCompletenessRow[]) {
  return gallerySaveAck(screen, galleryRowsToBindings(screen), galleryRowsToBindings(before));
}

describe("gallerySaveAck (BACKLOG-0317)", () => {
  it("a new gallery whose images all lack alt is held, not saved, and names the count and title", () => {
    const fresh = row({ name: "rooms", title: "Rooms and Finishes", items: noAlt(4) });
    const result = ack([row(), fresh], [row()]);
    expect(result).toEqual({
      kind: "held",
      message: "Not saved yet — add alt text to 4 images in Rooms and Finishes.",
    });
  });

  it("one image needing alt reads singular", () => {
    const fresh = row({ name: "rooms", title: "Rooms", items: noAlt(1) });
    expect(ack([fresh], [])).toEqual({
      kind: "held",
      message: "Not saved yet — add alt text to 1 image in Rooms.",
    });
  });

  it("a partly complete gallery is held for its missing images even though the rest stored", () => {
    const partial = row({ items: [...row().items, ...noAlt(2)] });
    expect(ack([partial], [])).toEqual({
      kind: "held",
      message: "Not saved yet — add alt text to 2 images in Summit 2025.",
    });
  });

  it("falls back to the Title-Cased name, then to the row number, for the gallery's label", () => {
    expect(ack([row({ title: "", name: "rooms", items: noAlt(2) })], [])).toMatchObject({
      message: "Not saved yet — add alt text to 2 images in Rooms.",
    });
    expect(ack([row(), row({ name: "", title: "" })], [row()])).toMatchObject({
      message: "Not saved yet — Gallery 2 needs a name.",
    });
  });

  it("several galleries missing alt roll up into one count", () => {
    const a = row({ name: "a", title: "A", items: noAlt(2) });
    const b = row({ name: "b", title: "B", items: noAlt(3) });
    expect(ack([a, b], [])).toEqual({
      kind: "held",
      message: "Not saved yet — add alt text to 5 images in 2 galleries.",
    });
  });

  it("a named gallery with no images is held until it has one", () => {
    expect(ack([row({ title: "Rooms", items: [] })], [])).toEqual({
      kind: "held",
      message: "Not saved yet — add images to Rooms.",
    });
  });

  it("a wrong-shaped name is held, since the row is dropped", () => {
    expect(ack([row({ name: "Rooms", title: "" })], [])).toMatchObject({
      kind: "held",
      message: "Not saved yet — Rooms needs a name.",
    });
  });

  it("galleries held for different reasons get one rollup", () => {
    const unnamed = row({ name: "", title: "" });
    const altless = row({ name: "b", items: noAlt(2) });
    expect(ack([unnamed, altless], [])).toEqual({
      kind: "held",
      message: "Not saved yet — 2 galleries still need a name, images or alt text.",
    });
  });

  it("a complete edit that changed the registry is saved (Undo is offered)", () => {
    const edited = row({ title: "Spring collection" });
    expect(ack([edited], [row()])).toEqual({ kind: "saved" });
  });

  it("a save that stored nothing new and held nothing is a no-op (no Undo)", () => {
    expect(ack([row()], [row()])).toEqual({ kind: "noop" });
  });

  it("held outranks no-op: the 0317 bug — an unchanged registry with pruned work on screen", () => {
    const fresh = row({ name: "new", title: "New", items: noAlt(2) });
    const result = ack([row(), fresh], [row()]);
    expect(result.kind).toBe("held");
  });
});

describe("storedGalleryRows (BACKLOG-0317: the clean baseline is what was STORED)", () => {
  it("keeps only what the PUT carried, so pruned work stays dirty", () => {
    const fresh = row({ name: "new", title: "New", items: noAlt(2) });
    const partial = row({ name: "part", items: [...row().items, ...noAlt(1)] });
    const stored = storedGalleryRows([row(), fresh, partial, row({ name: "" })]);
    expect(stored.map((g) => g.name)).toEqual(["event-recap", "part"]);
    expect(stored[1].items).toHaveLength(1);
    expect(galleryRowsToBindings(stored)).toEqual(
      galleryRowsToBindings([row(), fresh, partial, row({ name: "" })]),
    );
  });

  it("keeps a row's own fields (its created_at stamp orders the list)", () => {
    const stamped = { ...row(), created_at: "2026-10-02T00:00:00Z" };
    expect(storedGalleryRows([stamped])[0]).toMatchObject({ created_at: "2026-10-02T00:00:00Z" });
  });
});
