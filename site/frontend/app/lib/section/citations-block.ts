// Citations block model + helpers (BLOCKS-09). A CitationsBlock holds an ordered list of
// Citation sub-primitives (an external source: title + optional url + optional note). The
// DISPLAYED number is derived from list order at render (never stored), so reordering
// renumbers with no edit. Types are re-exported from the generated contract (DOD-2).
//
// `cid` is a STABLE, opaque, slug-shaped handle minted ONCE at add-time and frozen — a title
// edit never changes it, so an inline reference (BLOCKS-10) that points at a cid never
// breaks. It is minted from day one even though nothing references it yet (the only
// forward-hook the inline-refs fast-follow needs). Standalone here; no inline refs.

import type { components } from "../api/types.gen";

export type CitationsBlock = components["schemas"]["CitationsBlock"];
export type Citation = components["schemas"]["Citation"];

// crypto.randomUUID() is [0-9a-f-] → matches the backend SLUG_REGEX, and is stable + unique
// within the block by construction (no collision-dedup needed). Minted on the client only
// (an add-citation click), so no SSR determinism concern.
function mintCid(): string {
  return crypto.randomUUID();
}

export function emptyCitation(): Citation {
  return { type: "citation", cid: mintCid(), title: "", url: null, note: null };
}

export function emptyCitationsBlock(): CitationsBlock {
  // Born with an obvious, required default label (John, 2026-07-03).
  return { type: "citations", title: "Sources", citations: [] };
}

export function isCitationsBlock(block: { type: string }): block is CitationsBlock {
  return block.type === "citations";
}

export function addCitation(block: CitationsBlock): CitationsBlock {
  return { ...block, citations: [...(block.citations ?? []), emptyCitation()] };
}

export function removeCitation(block: CitationsBlock, index: number): CitationsBlock {
  const cs = (block.citations ?? []).slice();
  if (index < 0 || index >= cs.length) return block;
  cs.splice(index, 1);
  return { ...block, citations: cs };
}

export function moveCitation(block: CitationsBlock, index: number, dir: "up" | "down"): CitationsBlock {
  const cs = (block.citations ?? []).slice();
  const target = dir === "up" ? index - 1 : index + 1;
  if (index < 0 || index >= cs.length || target < 0 || target >= cs.length) return block;
  [cs[index], cs[target]] = [cs[target], cs[index]];
  return { ...block, citations: cs };
}

export function updateCitation(block: CitationsBlock, index: number, c: Citation): CitationsBlock {
  const cs = (block.citations ?? []).slice();
  if (index < 0 || index >= cs.length) return block;
  cs[index] = c;
  return { ...block, citations: cs };
}
