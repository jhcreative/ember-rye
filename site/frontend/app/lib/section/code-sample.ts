// Code-sample block model (BACKLOG-0417). Types re-export from the generated contract (DOD-2);
// the factory mints the empty block the +Panel inserts.
//
// `code` is REQUIRED at the backend edge (min_length 1, not blank). A just-added sample is born
// empty and kept in client state, but held out of the save payload until it carries code
// (PQ-21 — heldBackReason), so autosave never 422s on work in progress.

import type { components } from "../api/types.gen";

export type CodeSampleBlock = components["schemas"]["CodeSampleBlock"];

/** Mirrors the backend bounds (schemas/text_blocks.py) so a paste is cut at the bound in the
 *  field instead of refused after the autosave. */
export const MAX_CODE_SAMPLE_LEN = 20_000;
export const MAX_CODE_LANGUAGE_LEN = 40;
export const MAX_CODE_CAPTION_LEN = 300;

export function emptyCodeSampleBlock(): CodeSampleBlock {
  return { type: "code_sample", code: "", language: null, caption: null };
}

/** Persistable once it carries visible code. A NUL is refused at the edge (jsonb cannot store
 *  it), so it holds the block back here too, with the reason, rather than 422 the whole save. */
export function codeSampleHeldBackReason(block: CodeSampleBlock): string | null {
  const code = block.code ?? "";
  if (!code.trim()) return "Not saved yet — add the code.";
  if (code.includes("\u0000")) return "Not saved yet — the code holds a NUL character; remove it.";
  return null;
}
