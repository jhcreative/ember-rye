import { describe, expect, it } from "vitest";

import { feedRowToBinding, seedFeedRow } from "./feed-row";
import { galleryRowsToBindings } from "./gallery-completeness";
import { seedGalleryRow } from "./gallery-row";
import { registryNewestFirst, stampNew } from "./registry-order";

// BACKLOG-0301: the Feeds and Galleries registries read newest first by their server-stamped
// `created_at`; rows from before 0301 have none and read after every dated row, in reverse
// array order (the order they were added). The stored array is never reordered.

interface Row {
  name: string;
  created_at?: string;
}
const at = (r: Row) => r.created_at;
const names = (rows: Row[]) => rows.map((r) => r.name);

describe("registryNewestFirst", () => {
  it("reads dated rows newest first, whatever the array order", () => {
    const stored: Row[] = [
      { name: "old", created_at: "2026-09-01T10:00:00Z" },
      { name: "newest", created_at: "2026-10-01T09:00:00Z" },
      { name: "middle", created_at: "2026-09-15T12:00:00+00:00" },
    ];
    expect(names(registryNewestFirst(stored, at))).toEqual([
      "newest",
      "middle",
      "old",
    ]);
  });

  it("puts undated rows after every dated row, in reverse array order (AC-2)", () => {
    // The array only ever appended, so the last undated row is the most recently added.
    const stored: Row[] = [
      { name: "legacy-1" },
      { name: "legacy-2" },
      { name: "dated", created_at: "2026-10-01T09:00:00Z" },
      { name: "legacy-3" },
    ];
    expect(names(registryNewestFirst(stored, at))).toEqual([
      "dated",
      "legacy-3",
      "legacy-2",
      "legacy-1",
    ]);
  });

  it("keeps rows one save stamped together in reverse array order", () => {
    // The save after 0301 dates every legacy row with that save's instant.
    const t = "2026-10-02T08:00:00Z";
    const stored: Row[] = [
      { name: "a", created_at: t },
      { name: "b", created_at: t },
      { name: "later", created_at: "2026-10-03T08:00:00Z" },
    ];
    expect(names(registryNewestFirst(stored, at))).toEqual(["later", "b", "a"]);
  });

  it("puts a row just added in this view on top, before it is saved (AC-4)", () => {
    const stored: Row[] = [
      { name: "saved", created_at: "2026-10-01T09:00:00Z" },
      { name: "legacy" },
    ];
    const added = stampNew({ name: "" }, new Date("2026-10-01T12:00:00Z"));
    expect(names(registryNewestFirst([...stored, added], at))).toEqual([
      "",
      "saved",
      "legacy",
    ]);
  });

  it("does not reorder or mutate the array it was given", () => {
    const stored: Row[] = [
      { name: "a" },
      { name: "b", created_at: "2026-10-01T09:00:00Z" },
    ];
    registryNewestFirst(stored, at);
    expect(names(stored)).toEqual(["a", "b"]);
  });
});

describe("the row mappers carry created_at in and never send it out", () => {
  it("gallery: seeded from the server, absent from the PUT body", () => {
    const row = seedGalleryRow({
      name: "booth",
      layout: "slide",
      lightbox: true,
      created_at: "2026-10-01T09:00:00Z",
      items: [{ media_id: "m1", alt: "Booth" }],
    });
    expect(row.created_at).toBe("2026-10-01T09:00:00Z");
    expect(galleryRowsToBindings([stampNew(row)])[0]).not.toHaveProperty(
      "created_at",
    );
    expect(
      seedGalleryRow({ name: "legacy", layout: "grid", lightbox: true }),
    ).not.toHaveProperty("created_at");
  });

  it("feed: seeded from the server, absent from the PUT body", () => {
    const row = seedFeedRow({
      kind: "rss",
      name: "news",
      url: "https://example.com/rss",
      count: 5,
      created_at: "2026-10-01T09:00:00Z",
    });
    expect(row.created_at).toBe("2026-10-01T09:00:00Z");
    expect(feedRowToBinding(stampNew(row))).not.toHaveProperty("created_at");
  });
});
