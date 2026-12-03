// FAQ block public renderer (BLOCKS-09). Each question is a collapsed-by-default Disclosure
// (the question is the summary, the answer the body) — the canonical FAQ accordion. Answers
// are fully in the server DOM (legible to search — PQ-1) whether or not a human expands them;
// FAQPage JSON-LD (faq-jsonld) is emitted separately from the same questions.
//
// The answer reuses renderInlines from section-render (the SAME escaped rich-inline emission
// as Section paragraphs — PQ-4), so bold/link render if present; empty paragraphs are
// dropped so a stray blank line never renders an empty <p>. The question prompt is text-only
// (PlainInline) and escaped by the Disclosure summary.

import { escapeHtml as esc } from "./html-escape";
import { renderInlines } from "./section-render";
import { renderDisclosure } from "./disclosure-render";
import type { components } from "./api/types.gen";

type FaqBlock = components["schemas"]["FaqBlock"];
type Question = components["schemas"]["Question"];

function promptText(q: Question): string {
  return (q.prompt ?? []).map((i) => i.text).join("");
}

/**
 * Render the FAQ block. Returns "" (honest empty) when no question has a prompt — an empty
 * FAQ shows nothing, never an empty accordion.
 *
 * BLOCKS-10: answer paragraphs thread the page-wide citation resolver (`citeNumbers`) and
 * the first-occurrence anchor set (`seenCiteRefs`), so a `[n]` inside a FAQ answer renders
 * and back-links exactly like one in a Section paragraph — FAQ answers get inline citations
 * for free (they already reuse `renderInlines`).
 */
export function renderFaq(
  block: FaqBlock,
  citeNumbers?: Map<string, number>,
  seenCiteRefs?: Set<string>,
): string {
  const questions = (block.questions ?? []).filter((q) => promptText(q).trim());
  if (questions.length === 0) return "";
  const items = questions
    .map((q) => {
      const answerHtml = (q.answer ?? [])
        .filter((p) => (p.inlines ?? []).some((i) => (i as { text?: string }).text?.trim()))
        .map((p) => `<p>${renderInlines(p.inlines, citeNumbers, seenCiteRefs)}</p>`)
        .join("");
      return renderDisclosure({
        label: promptText(q),
        bodyHtml: answerHtml,
        className: "tlr-faq-item",
      });
    })
    .join("");
  const heading =
    block.title && block.title.trim()
      ? `<h2 class="tlr-faq-title">${esc(block.title)}</h2>`
      : "";
  return `<section class="tlr-faq" aria-label="Frequently asked questions">${heading}${items}</section>`;
}
