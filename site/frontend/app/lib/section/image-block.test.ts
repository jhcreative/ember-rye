import { describe, it, expect } from "vitest";

import {
  altCaptionConflict,
  buildInlineImage,
  buildGalleryImage,
  emptyImageBlock,
  fitOf,
  DEFAULT_IMAGE_FIT,
  IMAGE_FIT_OPTIONS,
  isImageBlock,
  variantOf,
  MAX_IMAGE_ALT_LEN,
  MAX_IMAGE_CAPTION_LEN,
  MAX_IMAGE_TITLE_LEN,
} from "./image-block";
import { type StackBlock, insertBlock, removeBlock, moveBlock } from "./block-stack";
import { emptySection } from "./section-model";

// BLOCKS-05 — the pure Image-block authoring model. The editor UI is proven in the
// e2e/keyboard specs; here we prove the load-bearing pure logic: AC-1 (it is its own
// outer-stack block, added via the SHARED arrange gesture, distinct from a Section
// figure), AC-2 (required alt + alt≠caption), AC-5 (xor by construction).

describe("AC-1 — the Image block is its OWN outer-stack block", () => {
  it("inserts a type:'image' block via the SHARED insertBlock op (not inside a Section)", () => {
    // The outer stack holds the common StackBlock discriminator (the same widen the
    // editor uses) — Section and Image are siblings at this altitude.
    const blocks: StackBlock[] = [emptySection()];
    const next = insertBlock(blocks, 1, emptyImageBlock());
    expect(next).toHaveLength(2);
    expect(next[1].type).toBe("image");
    // It is a sibling in the OUTER stack — never a node inside the Section's nodes.
    const section = next[0] as { type: string; nodes?: unknown[] };
    expect(section.type).toBe("section");
    const sectionHasImageNode = (section.nodes ?? []).some(
      (n) => (n as { type?: string }).type === "image",
    );
    expect(sectionHasImageNode).toBe(false);
  });

  it("reorders/removes via the SAME arrange ops as any block (AC-1)", () => {
    const blocks: StackBlock[] = [emptySection(), emptyImageBlock()];
    // Move the Image block up — the same moveBlock op a Section uses.
    const moved = moveBlock(blocks, 1, "up");
    expect(moved[0].type).toBe("image");
    // Remove it via the same removeBlock op.
    const removed = removeBlock(moved, 0);
    expect(removed).toHaveLength(1);
    expect(removed[0].type).toBe("section");
  });

  it("is a distinct discriminator: an Image block carries no float-only fields (ADR-0023 Decision 2)", () => {
    const built = buildInlineImage({ media_id: "m-1", alt: "an image" });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(isImageBlock(built.block)).toBe(true);
    // The float-only fields (placement / float_width) belong to a Section FigureNode,
    // NOT to a page Image block — they are never set here.
    expect("placement" in built.block).toBe(false);
    expect("float_width" in built.block).toBe(false);
  });
});

describe("AC-2 — required alt + alt≠caption", () => {
  it("refuses an empty / whitespace alt (no block committed)", () => {
    expect(buildInlineImage({ media_id: "m-1", alt: "" }).ok).toBe(false);
    expect(buildInlineImage({ media_id: "m-1", alt: "   " }).ok).toBe(false);
  });

  it("refuses a missing media reference", () => {
    expect(buildInlineImage({ media_id: "", alt: "real alt" }).ok).toBe(false);
  });

  it("commits a valid inline image with the trimmed alt", () => {
    const r = buildInlineImage({ media_id: "  m-1 ", alt: "  a florist  " });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.block.media_id).toBe("m-1");
    expect(r.block.alt).toBe("a florist");
  });

  it("refuses an over-300 alt rather than truncating (AC-2/AC-10)", () => {
    const long = "a".repeat(MAX_IMAGE_ALT_LEN + 1);
    expect(buildInlineImage({ media_id: "m-1", alt: long }).ok).toBe(false);
  });

  it("altCaptionConflict flags byte-equal alt/caption, clears when they differ (the gallery rule)", () => {
    expect(altCaptionConflict("Dahlias at the bench", "Dahlias at the bench")).toBe(true);
    expect(altCaptionConflict("  same  ", "same")).toBe(true); // post-trim equality
    expect(altCaptionConflict("alt text", "a different caption")).toBe(false);
    // An empty side is never a conflict (you can have alt with no caption).
    expect(altCaptionConflict("alt", "")).toBe(false);
    expect(altCaptionConflict("", "caption")).toBe(false);
  });

  it("refuses a build whose alt equals its caption (alt≠caption — ADR-0021)", () => {
    const r = buildInlineImage({ media_id: "m-1", alt: "same line", caption: "same line" });
    expect(r.ok).toBe(false);
  });

  it("accepts distinct alt + caption and keeps both (trimmed)", () => {
    const r = buildInlineImage({
      media_id: "m-1",
      alt: "a florist arranging dahlias",
      caption: "  Spring window, just in  ",
      title: "  In bloom  ",
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.block.caption).toBe("Spring window, just in");
    expect(r.block.title).toBe("In bloom");
  });

  it("omits empty title/caption rather than storing '' (PQ-5 honesty)", () => {
    const r = buildInlineImage({ media_id: "m-1", alt: "alt", title: "  ", caption: "" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect("title" in r.block).toBe(false);
    expect("caption" in r.block).toBe(false);
  });

  it("refuses an over-bound title/caption (AC-10)", () => {
    expect(
      buildInlineImage({ media_id: "m-1", alt: "alt", title: "t".repeat(MAX_IMAGE_TITLE_LEN + 1) }).ok,
    ).toBe(false);
    expect(
      buildInlineImage({ media_id: "m-1", alt: "alt", caption: "c".repeat(MAX_IMAGE_CAPTION_LEN + 1) }).ok,
    ).toBe(false);
  });
});

describe("AC-5 — xor by construction (the editor can never build both/neither)", () => {
  it("an inline build sets media_id ONLY, never gallery_name", () => {
    const r = buildInlineImage({ media_id: "m-1", alt: "alt" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.block.media_id).toBe("m-1");
    expect(r.block.gallery_name).toBeUndefined();
  });

  it("a gallery build sets gallery_name ONLY, never media_id/alt", () => {
    const r = buildGalleryImage("event-recap");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.block.gallery_name).toBe("event-recap");
    expect(r.block.media_id).toBeUndefined();
    expect(r.block.alt).toBeUndefined();
  });

  it("refuses an empty gallery name", () => {
    expect(buildGalleryImage("").ok).toBe(false);
    expect(buildGalleryImage("   ").ok).toBe(false);
  });

  it("variantOf reads the set source (gallery_name → gallery, else inline)", () => {
    expect(variantOf({ type: "image", fit: "cover", gallery_name: "g" })).toBe("gallery");
    expect(variantOf({ type: "image", fit: "cover", media_id: "m-1", alt: "a" })).toBe("inline");
    // An empty draft (neither set) opens into the inline authoring path.
    expect(variantOf(emptyImageBlock())).toBe("inline");
  });
});

// ── BACKLOG-0201 — the fit vocabulary the editor's Segmented control reads ─────────
describe("image fit (BACKLOG-0201 AC-1)", () => {
  it("defaults every newly built block to cover — the opt-in is the author's, not ours", () => {
    expect(DEFAULT_IMAGE_FIT).toBe("cover");
    expect(emptyImageBlock().fit).toBe("cover");
    const inline = buildInlineImage({ media_id: "m-1", alt: "a portrait" });
    expect(inline.ok && inline.block.fit).toBe("cover");
    const gallery = buildGalleryImage("event-recap");
    expect(gallery.ok && gallery.block.fit).toBe("cover");
  });

  it("offers exactly two choices, labelled in the author's words — 'Whole image', not 'contain'", () => {
    expect(IMAGE_FIT_OPTIONS.map((o) => o.value)).toEqual(["cover", "contain"]);
    expect(IMAGE_FIT_OPTIONS.find((o) => o.value === "contain")?.label).toBe("Whole image");
    expect(IMAGE_FIT_OPTIONS.find((o) => o.value === "cover")?.label).toBe("Cropped (3:2)");
  });

  it("fitOf reads a block with no fit key (stored before 0201) as cover, and only 'contain' as contain", () => {
    const legacy = { type: "image", media_id: "m-1", alt: "a" } as unknown as Parameters<typeof fitOf>[0];
    expect(fitOf(legacy)).toBe("cover");
    expect(fitOf({ type: "image", fit: "cover", media_id: "m-1", alt: "a" })).toBe("cover");
    expect(fitOf({ type: "image", fit: "contain", media_id: "m-1", alt: "a" })).toBe("contain");
  });
});
