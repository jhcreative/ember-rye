// Small-print render (BACKLOG-0414). A SmallprintBlock → `<p class="tlr-smallprint">`.
//
// The runs are a Section paragraph's and render through `renderInlines`, the paragraph's own
// emitter: the same escaping, the same `safeHref` link allow-list, the same page-wide cite
// numbering and first-occurrence anchors. No second copy of any of them. A paragraph, not an
// <aside> or <small> wrapper: it is part of the post's text (a disclaimer, a credit line, terms),
// set a step smaller and muted by the stylesheet — and plain text in the page's DOM (BP-2).
//
// The `marker` is a tool's handle in the stored JSON and is never rendered.
//
// Honest-empty (PQ-5): runs with no visible text render nothing.

import type { components } from "./api/types.gen";
import { renderInlines } from "./section-render";

type SmallprintBlock = components["schemas"]["SmallprintBlock"];

export function renderSmallprint(
  block: SmallprintBlock,
  citeNumbers?: Map<string, number>,
  seenCiteRefs?: Set<string>,
): string {
  const inlines = block.inlines ?? [];
  const hasText = inlines.some((run) => run.type !== "cite" && (run.text ?? "").trim() !== "");
  if (!hasText) return "";
  return `<p class="tlr-smallprint">${renderInlines(inlines, citeNumbers, seenCiteRefs)}</p>`;
}
