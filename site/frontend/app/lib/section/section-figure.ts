// The Section float's own edits: its side, its width, its caption (BACKLOG-0372) and removing it.
// Split out of ./section-model, which is past its BACKLOG-0233 ceiling; section-model re-exports
// these, so every caller's import path is unchanged. Pure: each returns a new block.

import type { FloatPlacement, FloatWidth, SectionBlock } from "./section-model";

/** The float caption's bound — the image block's (ADR-0023), restated by the schema. */
export const MAX_FIGURE_CAPTION_LEN = 500;

/** Set the float side on the image (the Pointer L/R toggle). No-op if no image. */
export function setImagePlacement(
  block: SectionBlock,
  placement: FloatPlacement,
): SectionBlock {
  if (block.image == null) return block;
  return { ...block, image: { ...block.image, placement } };
}

/** Set the desktop float width (the 300/400/600 choice). Bounded to {300,400,600} by the
 *  FloatWidth type (300/400/600) — an out-of-set value is a COMPILE error. No-op if no image. */
export function setImageWidth(block: SectionBlock, width: FloatWidth): SectionBlock {
  if (block.image == null) return block;
  return { ...block, image: { ...block.image, float_width: width } };
}

/** Remove the image (its on-image Remove). The media stays in the library — removing a
 *  float deletes the REFERENCE only (PQ-5, never a cascade). The +Image offer returns. */
export function removeImage(block: SectionBlock): SectionBlock {
  if (block.image == null) return block;
  return { ...block, image: null };
}

/** Set or clear the float's caption (BACKLOG-0372). Stored as typed, NOT trimmed: this runs on every
 *  keystroke, and trimming here ate the space after each word as it was typed (cold review B1). The
 *  render and the loader trim. Blank removes the key, so a figure with no caption serializes exactly
 *  as a v1.0.3 figure did. Held to its bound. No-op if no image. */
export function setImageCaption(block: SectionBlock, caption: string): SectionBlock {
  if (block.image == null) return block;
  const { caption: _old, ...figure } = block.image;
  const next = caption.slice(0, MAX_FIGURE_CAPTION_LEN);
  return { ...block, image: next.trim() ? { ...figure, caption: next } : figure };
}
