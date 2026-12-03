// Callout model + the bridge to the prose surface (BACKLOG-0340). Types re-exported from the
// generated contract (DOD-2).
//
// The body is the Section's own `p | ul | ol`, so it is edited by the SectionEditor's
// `variant="prose"` (the same bridge the Sellable pitch uses): the callout is shown to it as a
// headless Section and read back by keeping only the kinds a callout admits. One rich-text
// editor in the Workbench, not two.

import type { components } from "../api/types.gen";

export type CalloutBlock = components["schemas"]["CalloutBlock"];
type SectionBlock = components["schemas"]["SectionBlock"];
type CalloutNode = NonNullable<CalloutBlock["content"]>[number];

/** Mirrors the backend body cap (schemas/content_blocks.py) so a save never 422s on it. */
export const MAX_CALLOUT_NODES = 50;

/** What the callout's foot offers: + Paragraph and + List (Numbered is the list rail's switch). */
export const CALLOUT_OFFERS = ["p", "ul"] as const;

/** Born with an empty title (held back and flagged until named — PQ-21) and one empty
 *  paragraph, so the caret has somewhere to land. */
export function emptyCalloutBlock(): CalloutBlock {
  return { type: "callout", title: "", content: [{ type: "p", inlines: [] }] };
}

export function isCalloutBlock(block: { type: string }): block is CalloutBlock {
  return block.type === "callout";
}

export function isCalloutComplete(block: CalloutBlock): boolean {
  return (block.title ?? "").trim().length > 0;
}

export function calloutAsSection(block: CalloutBlock): SectionBlock {
  return {
    type: "section",
    headline: { type: "h2", inlines: [] },
    content: block.content ?? [],
    keep_narrow: false,
  };
}

export function sectionToCallout(block: CalloutBlock, section: SectionBlock): CalloutBlock {
  const content = (section.content ?? []).filter(
    (n): n is CalloutNode => n.type === "p" || n.type === "ul" || n.type === "ol",
  );
  return { ...block, content: content.slice(0, MAX_CALLOUT_NODES) };
}
