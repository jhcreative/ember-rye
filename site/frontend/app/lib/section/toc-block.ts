// Table-of-Contents block model (BLOCKS-09) — a DERIVED block. It stores nothing but an
// optional disclosure `title`; the entries are the page's own Section headings, collected
// at render (heading-registry), so the TOC can never drift from the headings it links to.
// The type is re-exported from the generated contract (DOD-2, no hand-mirror).

import type { components } from "../api/types.gen";

export type TableOfContentsBlock = components["schemas"]["TableOfContentsBlock"];

/** A fresh, empty TOC block — the inline `+` inserts this. It has no stored entries; it
 *  derives them from the page's Section headings at render. */
export function emptyTocBlock(): TableOfContentsBlock {
  return { type: "toc" };
}

export function isTocBlock(block: { type: string }): block is TableOfContentsBlock {
  return block.type === "toc";
}
