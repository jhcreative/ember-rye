import { describe, expect, it } from "vitest";

import type { PageRead } from "./api.server";
import { blankFeedRow, feedRowToBinding, seedFeedRow, type StaticFeedMeta } from "./feed-row";

type StoredFeedBinding = NonNullable<PageRead["feeds"]>[number];

// The envelope `tools/bigcommerce/import_reviews.py` writes for Rockstar's six feeds — every
// field populated so a lost key shows up as a diff, not as a coincidence.
const envelope: StaticFeedMeta = {
  source: "bigcommerce",
  business_name: "Rockstar Blends",
  profile_url: "https://rockstarblends.com/rockstar-woman/",
  fetched_at: "2026-09-16T14:02:11Z",
  rating_summary: { average: 4.8, total_count: 27 },
};

// What the PUT actually carries: the mappers mark an absent optional as `undefined` and
// JSON drops it on the wire, so the wire shape — not the object — is what round-trips.
// Keys sorted so the comparison is about presence and value, never insertion order.
const wireOf = (v: unknown): string =>
  JSON.stringify(v, (_k, x) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort())
      : x,
  );

const stored: StoredFeedBinding = {
  kind: "static",
  name: "reviews",
  title: "What women say",
  count: 6,
  feed_type: "reviews",
  records: [
    { author_name: "Dana", rating: 5, text: "Slept through the night for the first time in a year." },
    { author_name: "Priya", rating: 4, text: "Took a week, then it just worked." },
  ],
  meta: envelope,
};

describe("feed-row — the static feed's envelope round-trips (BACKLOG-0173)", () => {
  it("loads `meta` into the row as stored", () => {
    // The bug in one assertion: before 0173 the row had no `meta` field, so this was
    // undefined the moment the page loaded — and the save below wrote a feed without it.
    expect(seedFeedRow(stored).meta).toEqual(envelope);
  });

  it("saves a loaded binding back byte-identical — records AND envelope", () => {
    // A key that flips between absent and null is the class of drift this guards.
    expect(wireOf(feedRowToBinding(seedFeedRow(stored)))).toBe(wireOf(stored));
  });

  it("a feed that never had an envelope does not acquire a `meta` key on save", () => {
    const { meta: _meta, ...noEnvelope } = stored;
    const wire = wireOf(feedRowToBinding(seedFeedRow(noEnvelope)));
    expect(wire).not.toContain('"meta"');
    expect(wire).toBe(wireOf(noEnvelope));
  });

  it("a stored `meta: null` loads as null and saves back without the key (honest absence)", () => {
    const row = seedFeedRow({ ...stored, meta: null });
    expect(row.meta).toBeNull();
    expect(wireOf(feedRowToBinding(row))).not.toContain('"meta"');
  });

  it("a fresh static row has no envelope; a non-static row never carries one", () => {
    expect(blankFeedRow("static").meta).toBeNull();
    const rss = seedFeedRow({ kind: "rss", name: "news", url: "https://example.com/rss", count: 5 });
    expect(rss.meta).toBeNull();
    expect(wireOf(feedRowToBinding(rss))).not.toContain('"meta"');
    const mod = seedFeedRow({
      kind: "module",
      name: "posts",
      module_key: "blog",
      feed_ref: "recent",
      count: 5,
    });
    expect(wireOf(feedRowToBinding(mod))).not.toContain('"meta"');
  });

  it("the envelope is opaque — an incomplete record is dropped on save, the envelope is not touched", () => {
    const row = seedFeedRow({
      ...stored,
      records: [...(stored.records ?? []), { author_name: "half", rating: 0, text: "" }],
    });
    const wire = feedRowToBinding(row) as { records: unknown[]; meta: unknown };
    expect(wire.records).toHaveLength(2);
    expect(wire.meta).toEqual(envelope);
  });
});
