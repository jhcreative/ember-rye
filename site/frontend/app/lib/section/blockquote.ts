// Blockquote block model (BLOCKS-11). A featured quote — a required `quote` and optional
// attribution (name), source (role/publication), and source link. Types re-export from the
// generated contract (DOD-2); the factory mints the empty block the +Panel inserts.
//
// `quote` is REQUIRED at the backend edge (min_length 1). A just-added blockquote is born
// empty and kept in client state, but PRUNED from the save payload until it carries a quote
// (PQ-21 — see dropIncompleteOuterBlocks in section-model), so autosave never 422s on WIP.

import type { components } from "../api/types.gen";

export type BlockquoteBlock = components["schemas"]["BlockquoteBlock"];

export function emptyBlockquoteBlock(): BlockquoteBlock {
  return {
    type: "blockquote",
    quote: "",
    attribution: null,
    source: null,
    source_url: null,
    background: "plain",
    background_media_id: null,
  };
}

export function isBlockquoteBlock(block: { type: string }): block is BlockquoteBlock {
  return block.type === "blockquote";
}

/** A blockquote is COMPLETE (persistable) once it carries non-blank quote text. Attribution
 *  and source are optional, so quote alone decides completeness (PQ-21 prune boundary). */
export function isBlockquoteComplete(block: BlockquoteBlock): boolean {
  return (block.quote ?? "").trim() !== "";
}
