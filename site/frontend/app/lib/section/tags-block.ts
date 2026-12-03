// Tags block model (BLOCKS-09) — a MARKER-ONLY block. It stores nothing but an optional
// lead-in `label`; the chips it shows are the PAGE's assigned tags, resolved at render
// (public) or from the live form's `tag_slugs` (editor). Nothing to keep in sync — the
// block reflects page state, it does not own a tag list. The type is re-exported from the
// generated contract (DOD-2, no hand-mirror).

import type { components } from "../api/types.gen";

export type TagsBlock = components["schemas"]["TagsBlock"];

/** A fresh, empty Tags block — the inline `+` inserts this. It has no content of its own;
 *  it renders the page's tags. */
export function emptyTagsBlock(): TagsBlock {
  return { type: "tags" };
}

export function isTagsBlock(block: { type: string }): block is TagsBlock {
  return block.type === "tags";
}
