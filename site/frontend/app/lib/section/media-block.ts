// The Media (feed) block authoring model — FEEDS-02c.
//
// A page Media block references a feed binding by name (`feed_name`) — the visual twin of
// the Code-tab {{#feed.NAME}} loop. The schema enforces xor {feed_name, embed_url}; the
// editor only ever sets feed_name here (the embed/video path is its own tab, deferred), so
// a freshly-added block is feed-only. `count` (1–9) overrides the binding's default window
// for THIS placement (D-4); omitted → the binding's own count.
//
// DOD-2 (no hand-mirrored types): re-exported from the generated OpenAPI union, so a
// backend schema change flows here automatically.

import type { components } from "../api/types.gen";

export type MediaBlock = components["schemas"]["MediaBlock"];

/** Discriminator guard — a page Media block (`type:'media'`). */
export function isMediaBlock(block: { type: string }): block is MediaBlock {
  return block.type === "media";
}

/** A fresh, empty feed block. feed_name "" is incomplete-by-design — it is dropped at the
 *  save boundary (dropIncompleteOuterBlocks) until the author picks a feed, so it never
 *  422s the {feed_name|embed_url} xor while in progress.
 *
 *  `placement` is set explicitly rather than left to the backend default, the same way
 *  `emptyBlockquoteBlock` sets `background`: a Pydantic field WITH a default is `required`
 *  in the generated type, because a response always carries it. Stating it here keeps the
 *  factory honest about the shape it returns instead of leaning on a coincidence. */
export function emptyMediaBlock(): MediaBlock {
  return { type: "media", feed_name: "", placement: "inline" };
}
