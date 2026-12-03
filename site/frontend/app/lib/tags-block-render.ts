// Tags block public renderer (BLOCKS-09). Emits the page's assigned tags as a row of
// chips that FLOW from the left, one <a> DOM node per chip (PQ-13/PQ-15 — sized to
// content, not stretched). Each chip navigates to the tag hub (/tag/{slug}); the count is
// the PUBLISHED-page count (the honest number a visitor can reach — PQ-5). This is a
// secondary-navigation block, so the container is a <nav>.
//
// SECURITY: same posture as section-render — every author value is escaped DOM text; the
// slug is shape-bounded at the edge (SLUG_REGEX) and escaped again on emit (defense-in-
// depth, so a hostile-shaped value can't break out of the href). `count` is a number.

import { escapeHtml as esc } from "./html-escape";

export interface TagChip {
  slug: string;
  name: string;
  /** Published (public-reachable) tagged-page count. */
  count: number;
}

/**
 * Render the Tags block. Returns "" (honest empty) when the page has no tags — a block that
 * reflects page state shows nothing when there's nothing to show, never an empty shell.
 */
export function renderTagsBlock(tags: TagChip[], label?: string | null): string {
  if (!Array.isArray(tags) || tags.length === 0) return "";
  const lead =
    label && label.trim()
      ? `<span class="tlr-tags-block-label">${esc(label)}</span>`
      : "";
  const chips = tags
    .map(
      (t) =>
        `<a class="tlr-tag-chip" href="/tag/${esc(t.slug)}">` +
        `<span class="tlr-tag-chip-name">${esc(t.name)}</span>` +
        `<span class="tlr-tag-chip-count">${esc(String(t.count))}</span>` +
        `</a>`,
    )
    .join("");
  return `<nav class="tlr-tags-block" aria-label="Tags">${lead}${chips}</nav>`;
}
