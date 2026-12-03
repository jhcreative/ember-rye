// FAQ block model + helpers (BLOCKS-09). A FaqBlock holds an ordered list of Question
// sub-primitives (a text-only prompt + a rich Paragraph[] answer). Types are re-exported
// from the generated contract (DOD-2, no hand-mirror).
//
// ANSWER AUTHORING (BLOCKS-09 scope note): the answer is modelled as real Paragraph[] (so
// it can carry bold/link and, later, inline citations — BLOCKS-10 — with no re-model). This
// story ships a PLAIN-TEXT answer editor (blank-line-separated paragraphs); the rich
// bold/link authoring UI reuses the SectionEditor prose surface and is a fast-follow (the
// same ProseListEditor extraction BLOCKS-10 needs). The stored shape is already correct, so
// nothing is thrown away by the later upgrade.

import type { components } from "../api/types.gen";

export type FaqBlock = components["schemas"]["FaqBlock"];
export type Question = components["schemas"]["Question"];
type Paragraph = components["schemas"]["Paragraph"];

export function emptyFaqBlock(): FaqBlock {
  // Born with an obvious, required default label (John, 2026-07-03) — the author renames
  // if they want, but the block never ships label-less.
  return { type: "faq", title: "Frequently Asked Questions", questions: [] };
}

export function emptyQuestion(): Question {
  return { type: "question", prompt: [], answer: [] };
}

export function isFaqBlock(block: { type: string }): block is FaqBlock {
  return block.type === "faq";
}

// ── Prompt (text-only PlainInline[]) ↔ a single string ────────────────────────

export function questionPromptText(q: Question): string {
  return (q.prompt ?? []).map((i) => i.text).join("");
}

export function setQuestionPrompt(q: Question, text: string): Question {
  return { ...q, prompt: text ? [{ text }] : [] };
}

// ── Answer (rich Paragraph[]) ↔ plain text, blank-line = paragraph break ──────
//
// The mapping is a clean inverse for normal input so a controlled textarea never eats a
// keystroke: an empty answer is []; otherwise each blank-line-separated block is one
// Paragraph (an all-empty block → an empty Paragraph, so a trailing blank line round-trips).
// Runs of 3+ blank lines collapse to one break (no stacked empty paragraphs — desired).

export function answerText(q: Question): string {
  return (q.answer ?? [])
    .map((p) => (p.inlines ?? []).map((i) => (i as { text?: string }).text ?? "").join(""))
    .join("\n\n");
}

export function setAnswerText(q: Question, text: string): Question {
  if (text === "") return { ...q, answer: [] };
  const answer: Paragraph[] = text
    .split(/\n{2,}/)
    .map((s) => (s !== "" ? { type: "p", inlines: [{ type: "text", text: s }] } : { type: "p", inlines: [] }));
  return { ...q, answer };
}

// ── Question list ops (add / remove / move / update) ──────────────────────────

export function addQuestion(block: FaqBlock): FaqBlock {
  return { ...block, questions: [...(block.questions ?? []), emptyQuestion()] };
}

export function removeQuestion(block: FaqBlock, index: number): FaqBlock {
  const qs = (block.questions ?? []).slice();
  if (index < 0 || index >= qs.length) return block;
  qs.splice(index, 1);
  return { ...block, questions: qs };
}

export function moveQuestion(block: FaqBlock, index: number, dir: "up" | "down"): FaqBlock {
  const qs = (block.questions ?? []).slice();
  const target = dir === "up" ? index - 1 : index + 1;
  if (index < 0 || index >= qs.length || target < 0 || target >= qs.length) return block;
  [qs[index], qs[target]] = [qs[target], qs[index]];
  return { ...block, questions: qs };
}

export function updateQuestion(block: FaqBlock, index: number, q: Question): FaqBlock {
  const qs = (block.questions ?? []).slice();
  if (index < 0 || index >= qs.length) return block;
  qs[index] = q;
  return { ...block, questions: qs };
}
