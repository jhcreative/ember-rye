// Heading registry (BLOCKS-09) — the SINGLE pass that assigns a stable anchor id to every
// Section heading on a page, so the Table-of-Contents block and the Section renderer agree
// on the EXACT same ids (the TOC's `#fragment` hrefs must equal the `id`s stamped on the
// `<h2>`/`<h3>`). Computing it once and threading the result to both is the DRY guarantee
// (PQ-4) — neither side re-derives and drifts.
//
// Only headings with non-blank text get an id + a TOC entry (an empty draft headline has
// nothing to link to). Collisions dedupe deterministically: the first "Pricing" → `pricing`,
// the next → `pricing-2`, then `pricing-3` — in document order, so ids are stable across a
// re-render as long as the headings don't change.
//
// BACKLOG-0416 — a Section may carry an AUTHOR-SET `anchor`, which never changes with its
// heading text (a deep link already sent elsewhere keeps working). Explicit anchors are
// reserved FIRST, before any auto id is assigned: an auto id that would equal one is suffixed
// instead, so the author's anchor never moves. A Section without an anchor keeps exactly the
// id it had before this field existed. Two Sections naming the same anchor: the first keeps
// it, the second is suffixed `-2`, deterministically.

import type { components } from "./api/types.gen";
import { slugify } from "./slugify";

type SectionBlock = components["schemas"]["SectionBlock"];

export interface TocHeading {
  level: 2 | 3;
  text: string;
  id: string;
}

// Ids for ONE section's headings, aligned to how renderSection emits them: `headline` (the
// h2) first, then `content[i]` for each content node IN ORDER — an h3 subheading carries its
// id, a paragraph or an empty heading is null. renderSection reads the same object to stamp
// the matching id on each element.
export interface SectionHeadingIds {
  headline: string | null;
  content: (string | null)[];
  /** BACKLOG-0416 — the author's anchor when the headline is empty: stamped on the
   *  `<section>` itself, so the anchor still lands somewhere. Absent otherwise. */
  section?: string | null;
}

export function plainText(inlines: { text: string }[] | undefined): string {
  if (!Array.isArray(inlines)) return "";
  return inlines.map((i) => i.text).join("");
}

/**
 * Walk the page's blocks once, assigning collision-free ids to every non-empty Section
 * heading. Returns the ordered heading list (for the TOC) plus a per-block-index id map
 * (for renderSection). Non-Section blocks contribute nothing.
 */
export function collectHeadings(blocks: { type: string }[]): {
  headings: TocHeading[];
  idsByBlock: Map<number, SectionHeadingIds>;
} {
  const headings: TocHeading[] = [];
  const idsByBlock = new Map<number, SectionHeadingIds>();
  const seen = new Map<string, number>();

  // Pass 1 (BACKLOG-0416): the author's anchors, in document order, before any auto id. Only
  // these are checked against below, so a page with no anchors assigns exactly the ids it did.
  const anchors = new Set<string>();
  const anchorByBlock = new Map<number, string>();
  blocks.forEach((block, i) => {
    if (block.type !== "section") return;
    const anchor = (block as SectionBlock).anchor;
    if (typeof anchor !== "string" || !anchor) return;
    let id = anchor;
    for (let n = 2; anchors.has(id); n += 1) id = `${anchor}-${n}`;
    anchors.add(id);
    anchorByBlock.set(i, id);
  });

  const assign = (text: string): string => {
    const bare = slugify(text);
    let n = seen.get(bare) ?? 0;
    let id = n === 0 ? bare : `${bare}-${n + 1}`;
    while (anchors.has(id)) {
      n += 1;
      id = `${bare}-${n + 1}`;
    }
    seen.set(bare, n + 1);
    return id;
  };

  blocks.forEach((block, i) => {
    if (block.type !== "section") return;
    const section = block as SectionBlock;
    const ids: SectionHeadingIds = { headline: null, content: [] };
    const anchor = anchorByBlock.get(i);

    const headlineText = plainText(section.headline?.inlines).trim();
    if (headlineText) {
      const id = anchor ?? assign(headlineText);
      ids.headline = id;
      headings.push({ level: 2, text: headlineText, id });
    } else if (anchor) {
      ids.section = anchor;
    }

    for (const node of section.content ?? []) {
      if (node.type === "h3") {
        const text = plainText(node.inlines).trim();
        if (text) {
          const id = assign(text);
          ids.content.push(id);
          headings.push({ level: 3, text, id });
          continue;
        }
      }
      // paragraph, or empty subheading → no anchor, but keep index alignment with content[]
      ids.content.push(null);
    }

    idsByBlock.set(i, ids);
  });

  return { headings, idsByBlock };
}
