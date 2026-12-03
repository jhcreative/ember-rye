// The stale-draft inline cleaners and the inline-mark vocabulary, split out of section-model.ts
// in v1.1.0 (BACKLOG-0233: section-model.ts may not grow). section-model re-exports
// INLINE_MARKS and InlineMark, so every existing import keeps working.
import type { components } from "../api/types.gen";

type Inline = components["schemas"]["Inline"];
type CiteInline = components["schemas"]["CiteInline"];
type RichInline = Inline | CiteInline;
type PlainInline = components["schemas"]["PlainInline"];

/** The whole inline-mark vocabulary: `strong` (Bold) and `em` (Italic). Link is NOT a
 *  mark — it is the `href` field — so a run can be bold, italic AND linked, in any
 *  combination. Mirrors the backend `InlineMark` Literal (DOD-2); the stale-draft
 *  cleaner reads THIS constant rather than naming marks itself, so the vocabulary has
 *  exactly one definition on this side. */
export const INLINE_MARKS = ["strong", "em"] as const;
export type InlineMark = (typeof INLINE_MARKS)[number];

/** Drop runs the backend would reject (`Inline.text` is min_length 1) and strip any
 *  out-of-vocabulary mark / non-string href. An empty run renders nothing, so dropping
 *  it is lossless; this prevents a stale/odd inline from 422-ing the whole save.
 *  BLOCKS-10: a citation-reference atom (`{type:"cite", cite_id}`) is PRESERVED verbatim —
 *  it has no `text`, so the old min-length check would have dropped it; we keep any atom
 *  carrying a non-empty string `cite_id` so a paragraph's citations survive the save
 *  boundary (a malformed/empty `cite_id` is dropped rather than 422-ing the whole save). */
export function cleanInlines(raw: unknown): RichInline[] {
  if (!Array.isArray(raw)) return [];
  const out: RichInline[] = [];
  for (const r of raw) {
    if (!r || typeof r !== "object") continue;
    const inl = r as { type?: unknown; text?: unknown; marks?: unknown; href?: unknown; cite_id?: unknown };
    if (inl.type === "cite") {
      if (typeof inl.cite_id === "string" && inl.cite_id.length > 0) {
        out.push({ type: "cite", cite_id: inl.cite_id } as CiteInline);
      }
      continue; // a cite atom carries no text/marks/href — nothing else to clean
    }
    if (typeof inl.text !== "string" || inl.text.length === 0) continue; // min_length 1
    const clean: Inline = { type: "text", text: inl.text };
    if (Array.isArray(inl.marks)) {
      // Filtered against the vocabulary CONSTANT, not a hardcoded name: the day `em` was
      // added, a hardcoded `=== "strong"` here would have silently stripped italic off
      // every stale draft on load — a data-losing bug with no error anywhere.
      const marks = inl.marks.filter((m): m is InlineMark =>
        (INLINE_MARKS as readonly string[]).includes(m as string),
      );
      if (marks.length) clean.marks = marks;
    }
    if (typeof inl.href === "string" && inl.href.length) clean.href = inl.href;
    out.push(clean);
  }
  return out;
}

/** A HEADING run is TEXT ONLY (`PlainInline`). Drop any `marks`/`href` a stale or
 *  legacy section's h2/h3 run carried: the new contract `extra="forbid"`s those keys, so
 *  a heading run with a mark/href would 422 the WHOLE save at the edge. We keep the text
 *  (lossless words) and strip the formatting, matching the airtight heading edge
 *  (BLOCKS-08 AC-5) — a pre-BLOCKS-08 bold/linked heading run can never reach the server
 *  as a mark/href, and a stale persisted draft coerces cleanly. */
export function cleanPlainInlines(raw: unknown): PlainInline[] {
  if (!Array.isArray(raw)) return [];
  const out: PlainInline[] = [];
  for (const r of raw) {
    if (!r || typeof r !== "object") continue;
    const inl = r as { text?: unknown };
    if (typeof inl.text !== "string" || inl.text.length === 0) continue; // min_length 1
    out.push({ text: inl.text });
  }
  return out;
}
