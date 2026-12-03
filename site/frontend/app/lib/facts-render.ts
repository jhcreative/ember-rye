// Facts render (BACKLOG-0506). A FactsBlock → `<dl class="tlr-facts">`.
//
// A description list, because that is what label and value rows ARE: each row a `<div>` (valid
// inside a `<dl>` since HTML 5.2, and the hook a row's rule and glyph hang on) holding one `<dt>`
// and a `<dd>` per value. A screen reader announces the pairs; search reads facts, not bullets.
//
// Every label and value is escaped DOM text. A value's link goes through the shared href
// allow-list (safeHref, core/href.py's mirror), and an off-site one opens in a new tab like every
// other authored link. A refused href renders the value as text, never a dead link.
//
// Honest-empty (PQ-5): a row with no label or no visible value is dropped, and a block with no
// rows left renders nothing.

import type { components } from "./api/types.gen";
import { escapeHtml as esc } from "./html-escape";
import { isOffSite, safeHref } from "./section-render";

type FactsBlock = components["schemas"]["FactsBlock"];
type FactValue = components["schemas"]["FactValue"];

function renderValue(value: FactValue): string {
  const text = (value.text ?? "").trim();
  if (!text) return "";
  const safe = value.href ? safeHref(value.href) : null;
  if (!safe) return `<dd>${esc(text)}</dd>`;
  const rel = isOffSite(safe)
    ? ` target="_blank" rel="noopener noreferrer"`
    : "";
  return `<dd><a class="tlr-facts__link" href="${esc(safe)}"${rel}>${esc(text)}</a></dd>`;
}

export function renderFacts(block: FactsBlock): string {
  const rows = (block.rows ?? [])
    .map((row) => {
      const label = (row.label ?? "").trim();
      const values = (row.values ?? []).map(renderValue).join("");
      if (!label || !values) return "";
      return `<div class="tlr-facts__row"><dt>${esc(label)}</dt>${values}</div>`;
    })
    .join("");
  return rows ? `<dl class="tlr-facts">${rows}</dl>` : "";
}
