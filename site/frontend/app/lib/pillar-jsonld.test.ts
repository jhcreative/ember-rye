// ALBUM-03 pillar ItemList JSON-LD — Jen's test contract §2 (LD-1…LD-5).
// Contract: docs/testing/2026-07-24-ALBUM-03-test-contract.md
//
// The album index as machine-readable data (BP-2, PQ-1). The load-bearing case is LD-4:
// structured data must describe the PUBLISHED site even when an admin previews the pillar
// with draft children visible — a preview must never emit machine claims about pages the
// public cannot reach.

import { describe, expect, it } from "vitest";

import { pillarItemListJsonLd } from "./pillar-jsonld";
import type { ChildLink } from "./pillar-slot";
import { CARD_CROP_ASPECT } from "./media-url";

const child = (over: Partial<ChildLink> = {}): ChildLink => ({
  slug: "web",
  title: "Web Design",
  cardMediaId: null,
  cardFocalX: null,
  cardFocalY: null,
  summary: null,
  status: "published",
  ...over,
});

const UUID_A = "3cdd055a-1400-4574-91ba-38fcae0b1d5e";
const ORIGIN = "https://example.test";

/** The emitter returns a serialized string; parse it back to assert on structure. */
const parse = (s: string | null) => (s === null ? null : JSON.parse(s.replace(/\\u003c/g, "<")));

describe("ALBUM-03 · pillar ItemList JSON-LD", () => {
  // LD-1 — the shape, the ordering, and the hierarchical URLs.
  it("LD-1: emits an ItemList with 1-based positions following sort_order", () => {
    const d = parse(
      pillarItemListJsonLd(
        "services",
        [
          child({ slug: "a", title: "Alpha" }),
          child({ slug: "b", title: "Beta" }),
          child({ slug: "c", title: "Gamma" }),
        ],
        ORIGIN,
      ),
    );
    expect(d["@context"]).toBe("https://schema.org");
    expect(d["@type"]).toBe("ItemList");
    expect(d.numberOfItems).toBe(3);
    expect(d.itemListElement.map((i: { position: number }) => i.position)).toEqual([1, 2, 3]);
    expect(d.itemListElement.map((i: { name: string }) => i.name)).toEqual(["Alpha", "Beta", "Gamma"]);
    // Hierarchical child URL, absolute when the origin is known (Rich Results prefers it).
    expect(d.itemListElement[0].url).toBe(`${ORIGIN}/services/a`);
  });

  // LD-2 — a covered child advertises its cover.
  it("LD-2: a child with a cover carries an absolute image URL", () => {
    const d = parse(pillarItemListJsonLd("services", [child({ cardMediaId: UUID_A })], ORIGIN));
    expect(d.itemListElement[0].image).toContain(`${ORIGIN}/api/media/${UUID_A}`);
    expect(d.itemListElement[0].image).toContain(`ar=${CARD_CROP_ASPECT}`);
  });

  // LD-3 — omit-empty. `image: null` or `image: ""` would be a machine-readable claim
  // that the page HAS a blank image (PQ-5); the key must be absent instead.
  it("LD-3: a coverless child omits `image` entirely — not null, not empty string", () => {
    const d = parse(pillarItemListJsonLd("services", [child()], ORIGIN));
    const item = d.itemListElement[0];
    expect(item.name).toBe("Web Design");
    expect("image" in item).toBe(false);
  });

  // LD-4 — THE case. In admin preview the visible grid legitimately shows draft cards;
  // the structured data must still describe only what the public can reach.
  it("LD-4: a draft child is absent from the ItemList even though its card renders", () => {
    const d = parse(
      pillarItemListJsonLd(
        "services",
        [
          child({ slug: "live", title: "Published One" }),
          child({ slug: "wip", title: "Draft One", status: "draft" }),
        ],
        ORIGIN,
      ),
    );
    expect(d.numberOfItems).toBe(1);
    expect(d.itemListElement.map((i: { name: string }) => i.name)).toEqual(["Published One"]);
    // Positions must RE-NUMBER around the omission — a list that starts at 1 and skips
    // to 3 is malformed structured data.
    expect(d.itemListElement[0].position).toBe(1);
  });

  it("LD-4b: an all-draft pillar emits no node at all rather than an empty ItemList", () => {
    expect(pillarItemListJsonLd("services", [child({ status: "draft" })], ORIGIN)).toBeNull();
    expect(pillarItemListJsonLd("services", [], ORIGIN)).toBeNull();
  });

  // LD-5 — the <script> break-out guard, identical to gallery-jsonld / feed-jsonld, plus
  // the relative-URL fallback when the request origin is unparseable.
  it("LD-5: a title containing </script> cannot break out of the script element", () => {
    const raw = pillarItemListJsonLd(
      "services",
      [child({ title: "</script><script>alert(1)</script>" })],
      ORIGIN,
    );
    expect(raw).not.toContain("</script>");
    // …and the value still round-trips intact once parsed.
    expect(parse(raw).itemListElement[0].name).toBe("</script><script>alert(1)</script>");
  });

  it("LD-6: a window offsets positions and states the whole list's size (BACKLOG-0128)", () => {
    const d = parse(
      pillarItemListJsonLd("blog", [child({ slug: "a" }), child({ slug: "b" })], ORIGIN, {
        firstPosition: 21,
        total: 42,
      }),
    );
    expect(d.itemListElement.map((i: { position: number }) => i.position)).toEqual([21, 22]);
    expect(d.numberOfItems).toBe(42);
  });

  it("LD-5b: falls back to same-origin relative URLs when the origin is unknown", () => {
    const d = parse(pillarItemListJsonLd("services", [child({ cardMediaId: UUID_A })], null));
    expect(d.itemListElement[0].url).toBe("/services/web");
    expect(d.itemListElement[0].image.startsWith("/api/media/")).toBe(true);
  });
});
