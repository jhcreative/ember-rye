// BLOCKS-04 — the pure figure model under the ADR-0024 C-pivot: the alt gate (AC-6
// build-or-refuse), the media reference (no-bytes), and the side/width commands on
// the Section's SINGLE `image` slot. Under C the float is ONE optional named slot
// (`block.image`, ≤1) — there is no flat `nodes[]` and no index; the +Image offer
// disappears once the slot is set, and a set replaces it.
//
// Level: unit (pure). A factory in, a node/block out — no DOM, no browser, no shared
// mutable state (PQ-7). The rendered surface (insert panel, Pointer toggle, width
// handle) is proven in the e2e; THIS proves the model those controls call is airtight:
// no alt → no figure; a figure carries a media_id REFERENCE, never bytes; the
// side/width are bounded to the closed vocabulary.

import { describe, expect, it } from "vitest";

import {
  type SectionBlock,
  coerceSectionBlocks,
  emptySection,
  hasImage,
  insertFigure,
  removeImage,
  setImage,
  setImageCaption,
  setImagePlacement,
  setImageWidth,
} from "./section-model";
import { MAX_FIGURE_CAPTION_LEN } from "./section-figure";
import { MAX_IMAGE_CAPTION_LEN } from "./image-block";

const M = "7b6f1c2e-0a1b-4c3d-8e5f-9a0b1c2d3e4f";

// A Section already carrying one body paragraph (the realistic insert target — the
// author sets the image while there is prose). No image yet.
const sectionWithProse = (): SectionBlock => ({
  type: "section", keep_narrow: false,
  headline: { type: "h2", inlines: [{ text: "A heading" }] },
  content: [{ type: "p", inlines: [{ type: "text", text: "a line of prose" }] }],
});

// ── AC-6 · The alt gate — no alt, no insert (insertFigure, the single build path) ──

describe("AC-6 insertFigure — alt required (the build-or-refuse gate)", () => {
  it("rejects an empty alt (no node built)", () => {
    const r = insertFigure({ media_id: M, alt: "" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/alt/i);
  });

  it("rejects a whitespace-only alt", () => {
    const r = insertFigure({ media_id: M, alt: "   \t " });
    expect(r.ok).toBe(false);
  });

  it("rejects an over-300-char alt (own-UI error, not a silent truncate)", () => {
    const r = insertFigure({ media_id: M, alt: "x".repeat(301) });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/too long/i);
  });

  it("accepts a non-empty alt and trims it onto FigureNode.alt", () => {
    const r = insertFigure({ media_id: M, alt: "  A florist at the bench  " });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.figure.type).toBe("figure");
      expect(r.figure.alt).toBe("A florist at the bench");
    }
  });

  it("rejects a missing media reference (no image, no insert)", () => {
    const r = insertFigure({ media_id: "", alt: "valid alt" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/image/i);
  });

  it("defaults to float-right + 400 (the §9 defaults, matching the schema)", () => {
    const r = insertFigure({ media_id: M, alt: "ok" });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.figure.placement).toBe("float-right");
      expect(r.figure.float_width).toBe(400);
    }
  });
});

// ── A reference, not a copy — no bytes in the tree (setImage → the image slot) ────

describe("setImage — stores a media reference into the single image slot", () => {
  it("the FigureNode carries only the media_id; serialization has no image bytes", () => {
    const { block, result } = setImage(sectionWithProse(), { media_id: M, alt: "ok" });
    expect(result.ok).toBe(true);
    expect(block.image?.media_id).toBe(M);
    expect(hasImage(block)).toBe(true);
    const json = JSON.stringify(block);
    expect(json).not.toMatch(/base64|data:image|blob:/);
  });

  it("the image is a NAMED slot, never a node in content (cardinality ≤1, structural)", () => {
    const { block } = setImage(sectionWithProse(), { media_id: M, alt: "ok" });
    // The prose is untouched in `content`; the figure lives ONLY in `image`.
    expect(block.content).toEqual([{ type: "p", inlines: [{ type: "text", text: "a line of prose" }] }]);
    expect((block.content ?? []).some((n) => (n as { type: string }).type === "figure")).toBe(false);
    expect(block.image?.type).toBe("figure");
  });

  it("re-setting the same image yields the same media_id (a stable reference)", () => {
    const first = setImage(sectionWithProse(), { media_id: M, alt: "first" }).block;
    const cleared = removeImage(first);
    expect(hasImage(cleared)).toBe(false);
    const again = setImage(cleared, { media_id: M, alt: "again" }).block;
    expect(again.image?.media_id).toBe(M);
  });

  it("set-replaces an existing image (idempotent set — the slot holds the latest)", () => {
    const a = setImage(sectionWithProse(), { media_id: M, alt: "first" }).block;
    const b = setImage(a, { media_id: M, alt: "second", float_width: 600 }).block;
    expect(b.image?.alt).toBe("second");
    expect(b.image?.float_width).toBe(600);
  });

  it("a refused build (no alt) leaves the block untouched (no node lands)", () => {
    const before = sectionWithProse();
    const { block, result } = setImage(before, { media_id: M, alt: "" });
    expect(result.ok).toBe(false);
    expect(block).toBe(before); // unchanged — same reference, image still absent
    expect(hasImage(block)).toBe(false);
  });
});

// ── The Pointer L/R side (setImagePlacement) ──────────────────────────────────

describe("setImagePlacement — the side toggle model", () => {
  it("flips float-right → float-left and back", () => {
    let { block } = setImage(emptySection(), { media_id: M, alt: "ok" });
    block = setImagePlacement(block, "float-left");
    expect(block.image?.placement).toBe("float-left");
    block = setImagePlacement(block, "float-right");
    expect(block.image?.placement).toBe("float-right");
  });

  it("no-ops when the Section has no image (nothing to place)", () => {
    const before = emptySection();
    const after = setImagePlacement(before, "float-left");
    expect(after).toBe(before);
  });
});

// ── The 400/600 width, bounded {400,600} (setImageWidth) ──────────────────────

describe("setImageWidth — the desktop width, bounded {400,600}", () => {
  it("sets 600 then back to 400", () => {
    let { block } = setImage(emptySection(), { media_id: M, alt: "ok" });
    block = setImageWidth(block, 600);
    expect(block.image?.float_width).toBe(600);
    block = setImageWidth(block, 400);
    expect(block.image?.float_width).toBe(400);
  });

  it("no-ops when the Section has no image", () => {
    const before = emptySection();
    expect(setImageWidth(before, 600)).toBe(before);
  });

  it("the build accepts only the bounded width via FigureInsert (compile + runtime)", () => {
    const r = insertFigure({ media_id: M, alt: "ok", float_width: 600 });
    expect(r.ok && r.figure.float_width).toBe(600);
  });
});

// ── removeImage — the on-image Remove drops the REFERENCE only (PQ-5) ──────────

describe("removeImage — clears the slot, never a media cascade", () => {
  it("removing returns the +Image offer (image becomes null) and keeps the rest", () => {
    const { block } = setImage(sectionWithProse(), { media_id: M, alt: "ok" });
    const cleared = removeImage(block);
    expect(cleared.image).toBeNull();
    expect(hasImage(cleared)).toBe(false);
    // The prose is untouched — removing the float is not a content edit.
    expect(cleared.content).toEqual([{ type: "p", inlines: [{ type: "text", text: "a line of prose" }] }]);
  });

  it("no-ops on a Section with no image", () => {
    const before = emptySection();
    expect(removeImage(before)).toBe(before);
  });
});

// ── BACKLOG-0372 · the float keeps its caption ─────────────────────────────────

describe("BACKLOG-0372 — the float's caption", () => {
  const withFigure = (): SectionBlock =>
    setImage(sectionWithProse(), { media_id: M, alt: "A plate" }).block;

  it("stores the caption as typed (a space after a word survives); blank leaves no key", () => {
    // Typed key by key, each keystroke one call: "Federico " must keep its space (cold review B1).
    let block = withFigure();
    for (const prefix of ["F", "Federico", "Federico ", "Federico Z"]) block = setImageCaption(block, prefix);
    expect(block.image?.caption).toBe("Federico Z");
    const set = setImageCaption(withFigure(), "Federico Zandomeneghi, 1890. ");
    expect(set.image?.caption).toBe("Federico Zandomeneghi, 1890. ");
    const cleared = setImageCaption(set, "   ");
    expect(cleared.image && "caption" in cleared.image).toBe(false);
  });

  it("holds the caption to its bound and is a no-op without an image", () => {
    expect(setImageCaption(withFigure(), "x".repeat(600)).image?.caption).toHaveLength(500);
    const bare = sectionWithProse();
    expect(setImageCaption(bare, "x")).toBe(bare);
  });

  it("the 500 bound is the image block's", () => {
    expect(MAX_FIGURE_CAPTION_LEN).toBe(MAX_IMAGE_CAPTION_LEN);
  });

  it("survives a load (trimmed there) — the normaliser used to drop it, deleting it on the next save", () => {
    const stored = setImageCaption(withFigure(), "A caption ");
    const [loaded] = coerceSectionBlocks([stored]);
    expect((loaded as SectionBlock).image?.caption).toBe("A caption");
  });

  it("the other float edits keep the caption", () => {
    const captioned = setImageCaption(withFigure(), "Kept");
    expect(setImagePlacement(captioned, "float-left").image?.caption).toBe("Kept");
    expect(setImageWidth(captioned, 600).image?.caption).toBe("Kept");
  });
});
