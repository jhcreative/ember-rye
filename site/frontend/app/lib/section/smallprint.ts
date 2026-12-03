// Small-print block model + the bridge to the prose surface (BACKLOG-0414). Types re-export from
// the generated contract (DOD-2).
//
// The runs are a paragraph's, so the block is edited by the SectionEditor's `prose` variant with
// NO foot offers — the table cell's one-run-list surface (0340): shown to it as a headless Section
// holding one paragraph, read back by folding every paragraph into one run list (an Enter that
// split it is undone, not lost) and cleaning the runs with the paragraph's own cleaner.

import type { components } from "../api/types.gen";
import { cleanInlines } from "./inline-clean";

export type SmallprintBlock = components["schemas"]["SmallprintBlock"];
type SectionBlock = components["schemas"]["SectionBlock"];
type RichInline = SmallprintBlock["inlines"][number];

/** Mirrors the backend run cap (schemas/prose.py MAX_INLINES_PER_NODE). */
export const MAX_SMALLPRINT_RUNS = 200;

export function emptySmallprintBlock(): SmallprintBlock {
  return { type: "smallprint", inlines: [], marker: null };
}

/** Persistable once some run carries visible text — the backend refuses fine print that says
 *  nothing (PQ-21: held back, with the reason, rather than 422 the page). */
export function smallprintHeldBackReason(block: SmallprintBlock): string | null {
  const hasText = (block.inlines ?? []).some(
    (run) => run.type !== "cite" && (run.text ?? "").trim() !== "",
  );
  return hasText ? null : "Not saved yet — add the fine print.";
}

export function smallprintAsSection(block: SmallprintBlock): SectionBlock {
  return {
    type: "section",
    headline: { type: "h2", inlines: [] },
    content: [{ type: "p", inlines: block.inlines ?? [] }],
    keep_narrow: false,
  };
}

/** Read the small print back: every paragraph's runs in order, joined by a space where the
 *  author split one with Enter, through the paragraph's cleaner. The marker is kept as it was:
 *  it belongs to the tool that stamped it, not to the editor. */
export function sectionToSmallprint(block: SmallprintBlock, section: SectionBlock): SmallprintBlock {
  const inlines: RichInline[] = [];
  for (const n of section.content ?? []) {
    if (n.type !== "p") continue;
    const runs = cleanInlines(n.inlines);
    if (inlines.length && runs.length) inlines.push({ type: "text", text: " " });
    inlines.push(...runs);
  }
  return { ...block, inlines: inlines.slice(0, MAX_SMALLPRINT_RUNS) };
}
