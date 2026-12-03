// Table-of-Contents public renderer (BLOCKS-09). Emits the page's Section headings as an
// ordered list of in-page anchor links, wrapped in the collapsed-by-default Disclosure
// (content fully in the server DOM — PQ-1). The `href`s point at the SAME ids the heading
// registry stamped on the `<h2>`/`<h3>` (collectHeadings is the single source, so they
// always match). h3 entries are visually indented under their h2 via a level class.
//
// SECURITY: heading text and ids are escaped on emit (the id is already a `[a-z0-9-]` slug,
// escaped anyway — defense-in-depth).

import { escapeHtml as esc } from "./html-escape";
import { renderDisclosure } from "./disclosure-render";
import type { TocHeading } from "./heading-registry";
import type { components } from "./api/types.gen";

type TableOfContentsBlock = components["schemas"]["TableOfContentsBlock"];

/**
 * Render the TOC. Returns "" (honest empty) when the page has no headings — a derived block
 * shows nothing when there's nothing to derive, never an empty disclosure shell.
 */
export function renderToc(block: TableOfContentsBlock, headings: TocHeading[]): string {
  if (!Array.isArray(headings) || headings.length === 0) return "";
  const items = headings
    .map(
      (h) =>
        `<li class="tlr-toc-item tlr-toc-item--h${h.level}">` +
        `<a href="#${esc(h.id)}">${esc(h.text)}</a></li>`,
    )
    .join("");
  const body = `<ol class="tlr-toc-list">${items}</ol>`;
  const label = block.title && block.title.trim() ? block.title : "On this page";
  return renderDisclosure({ label, bodyHtml: body, className: "tlr-toc" });
}
