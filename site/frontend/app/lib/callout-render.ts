// Callout render (BACKLOG-0340). A CalloutBlock → `<aside class="tlr-callout">`.
//
// A landmark named by its title (`aria-label`), so two callouts on one page read as two
// different asides in a screen reader's landmark list, with no id to collide with a heading
// slug or a side-panel copy. The title is a styled `<p>`, NOT a heading (Madi): the page's
// h2/h3 outline drives the TOC and the heading registry, and a box beside the prose is not a
// section of it.
//
// The body is the Section's own nodes (`p | ul | ol`) and renders through
// `renderSectionContent` — the same emitter, the same escaping, the same list renderer, the
// same page-wide cite numbering. No second copy of any of them.
//
// Measure by construction: `.tlr-callout` is held to `$tlr-measure` in the stylesheet,
// whatever width the page column opened to. Honest-empty (PQ-5): no title, or a body with no
// visible text, renders nothing.

import type { components } from "./api/types.gen";
import { escapeHtml as esc } from "./html-escape";
import { renderSectionContent } from "./section-render";

type CalloutBlock = components["schemas"]["CalloutBlock"];

export function renderCallout(
  block: CalloutBlock,
  citeNumbers?: Map<string, number>,
  seenCiteRefs?: Set<string>,
): string {
  const title = (block.title ?? "").trim();
  if (!title) return "";
  const body = renderSectionContent(block.content ?? [], undefined, citeNumbers, seenCiteRefs).join("");
  if (!body.trim()) return "";
  return (
    `<aside class="tlr-callout" aria-label="${esc(title)}">` +
    `<p class="tlr-callout-title">${esc(title)}</p>${body}</aside>`
  );
}
