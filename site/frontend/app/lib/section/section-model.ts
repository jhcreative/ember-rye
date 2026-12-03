// The Section authoring model — BLOCKS-03 (ADR-0024, the structured C-pivot).
//
// This module is the PURE editor model: the typed tree the surface reads/writes,
// and the closed set of commands that mutate it. There is NO HTML here and NO
// freeform-string field — the editor's whole value is the typed `SectionBlock`
// tree, so an edit cannot produce anything outside the contract (AC-1, DOD-2).
//
// THE C-PIVOT (ADR-0024): the Section is no longer a flat `nodes[]` list with a
// line-type toggle. It is a BOUNDED composition: a REQUIRED, born-occupied `headline`
// (h2), one ordered `content` list of INTERSPERSED `h3`/`p` nodes (0..N, reorderable,
// closed to {h3, p}), and an OPTIONAL `image` (a float). Cardinality (1 h2 / ≤1 image)
// and the forced-first headline are STRUCTURAL — there is no representable state for
// "two headlines", "h2 in the middle", or an h4+. Subheadings are unbounded and live in
// the content list (2026-06-25 amendment — they use paragraph logic). This is the
// airtight-by-construction principle ADR-0022 applied to markup, now applied to STRUCTURE.
//
// What is PRESERVED from ADR-0022 (verbatim): each node is still a constrained
// inline surface — the explode/coalesce/toggleBold/setLink/insertText machinery
// below is unchanged; it operates on ONE node's `inlines`, and is blind to which
// slot the node lives in. The element model changed; the text-editing core did not.
//
// DOD-2 (no hand-mirrored types): the node/inline/block shapes are RE-EXPORTED from
// the generated OpenAPI union (`app/lib/api/types.gen.ts`). If the backend contract
// changes, these aliases change with it — the editor cannot drift from the schema.

import type { components } from "../api/types.gen";
import type { CellMark } from "./table-block";
import {
  isList,
  list,
  listItem,
  getList,
  setList as setListAt,
  insertListItem,
  removeListItem,
  type AnyList,
  type ListItem,
} from "./list-model";
import { cleanInlines, cleanPlainInlines } from "./inline-clean";
import { isSectionAnchor } from "./section-anchor";
import { sectionEyebrowKey } from "./section-eyebrow";
// inline-clean.ts and section-anchor.ts were split out in v1.1.0 (BACKLOG-0233); re-exported.
export { INLINE_MARKS, type InlineMark } from "./inline-clean";
export { SECTION_ANCHOR_RE, isSectionAnchor } from "./section-anchor";
// The two lists and their item commands live in list-model.ts (BACKLOG-0340); re-exported here
// so every existing import of them from section-model keeps working.
export { dropIncompleteOuterBlocks, galleryHoldsTheSave, heldBackReason, riskMessage, savedBlockAtRisk } from "./held-back";
export {
  isList,
  list,
  listItem,
  getList,
  setListKind,
  insertListItem,
  removeListItem,
  moveListItem,
} from "./list-model";

// ── The generated contract shapes (single source of truth) ───────────────────
export type Inline = components["schemas"]["Inline"];
// BLOCKS-10: an inline CITATION-REFERENCE atom — `{ type:"cite", cite_id }` and nothing
// else (no text/marks/href). It lives ONLY in a paragraph's rich-inline list (a heading
// stays text-only PlainInline, so it structurally cannot cite). Re-exported from the
// generated union (DOD-2, no hand-mirror). `RichInline` is the paragraph run vocabulary:
// a text run OR a cite atom (matches the generated `Paragraph.inlines` element type).
export type CiteInline = components["schemas"]["CiteInline"];
export type RichInline = Inline | CiteInline;

// A single ZERO-WIDTH SPACE. A cite atom occupies EXACTLY ONE caret offset in the editor's
// character-offset model: the editor projects the atom as a `<sup contenteditable="false">`
// carrying this one character, so caret.ts (which counts text-node `textContent.length`)
// naturally counts it as 1 — the model and the DOM agree without touching the caret code.
const CITE_ZWSP = "\u200B";
// A HEADING run (h2/h3) — text only, no marks, no href (BLOCKS-08 AC-5). Pete's edge
// type: `PlainInline {text}` with `extra="forbid"`, so a heading literally cannot carry
// formatting on the wire. Re-exported from the generated union (DOD-2, no hand-mirror).
export type PlainInline = components["schemas"]["PlainInline"];
export type Headline = components["schemas"]["Headline"];
export type Subheading = components["schemas"]["Subheading"];
export type Paragraph = components["schemas"]["Paragraph"];
export type FigureNode = components["schemas"]["FigureNode"];
export type SectionBlock = components["schemas"]["SectionBlock"];
// A CTA content node (a centred brand-primary button) — `{ type:"cta", label, href }`.
// NOT a prose node: it carries no `inlines`, so the inline-editing core never touches it
// (getNode returns undefined at a cta slot). Re-exported from the generated union (DOD-2).
export type Cta = components["schemas"]["CallToAction"];
// A bulleted list (`<ul>`) content node and its `<li>` item (John, 2026-08-01). The ITEM
// carries the same rich run vocabulary as a paragraph — so bold/italic/link/cite work
// inside a bullet — which is exactly why it can join `ProseNode` below and reuse the whole
// inline-editing core untouched. Re-exported from the generated union (DOD-2).
export type { ListNode, OrderedListNode, ListItem, AnyList, ListKind } from "./list-model";

// A prose node is one of the four inline-bearing kinds — headline (h2) / subheading (h3) /
// paragraph (p) / list item (li). They share the same shape (`{ type, inlines }`), so the
// inline-run commands take this union and are agnostic to which kind the node is. A list
// ITEM is prose; the list itself (the `<ul>`) is a container and is NOT — which is the
// whole reason `insertText`/`toggleMark`/`setLink` needed no change to serve a bullet.
export type ProseNode = Headline | Subheading | Paragraph | ListItem;

// A CONTENT node is what lives in the Section body list: an h3 subheading, a p
// paragraph, a cta button, OR a ul bulleted list — interspersed and reorderable (ADR-0024
// amendment 2026-06-25; cta added 2026-07-03, ul 2026-08-01). Subheadings/paragraphs are
// PROSE (inline-editable); a cta is a leaf form (label + href); a ul is a CONTAINER whose
// items are the editable prose. The headline (h2) is the fixed slot.
export type ContentNode = Subheading | Paragraph | Cta | AnyList;
export type ContentKind = "h3" | "p" | "cta" | "ul";

// ── Node addressing ───────────────────────────────────────────────────────────
//
// A node is the fixed `headline` slot, a position in the ordered `content` list, or —
// one level down — an ITEM inside a list at a content position. The editor focuses exactly
// one element; this names the focused node.
//
// The `item` address is the ONE nesting the Section admits, and it is bounded: an item
// address is only ever valid at a content index holding a `ul`, and a list holds nothing
// but items, so there is no deeper address to represent. Every inline command takes a
// NodeAddr, so adding this third form taught bold/italic/link/cite/typing/paste to work
// inside a bullet without any of them learning what a list is.
export type NodeAddr =
  | { kind: "headline" }
  | { kind: "content"; index: number }
  | { kind: "item"; index: number; item: number };

export const HEADLINE: NodeAddr = { kind: "headline" };
export const contentAddr = (index: number): NodeAddr => ({ kind: "content", index });
export const itemAddr = (index: number, item: number): NodeAddr => ({
  kind: "item",
  index,
  item,
});

// ── The CLOSED vocabulary the editor may emit (the airtight constraint) ───────
//
// AC-9: these are the ONLY node types and the ONLY mark the surface can produce.
// Exported so the test suite can assert the editor's command set equals exactly
// this set (no escape hatch), and so the paste sanitizer shares one definition of
// "allowed" (DRY). Note the C change: the editor can no longer CREATE an h2 freely —
// the headline is born-occupied (the one fixed h2 slot), while h3/p are content nodes
// added at the caret; these are the node `type`s that legally EXIST in the tree.
export const NODE_TYPES = ["h2", "h3", "p"] as const;
export type NodeType = (typeof NODE_TYPES)[number];


/** Every node `type` that may exist in a Section tree. A node outside this set is a
 *  leak. (`figure` is the image slot; `cta` is a button content node; `ul` is a list
 *  container and `li` its item — of these only `li` is a prose node.) */
export const ALLOWED_NODE_TYPES = ["h2", "h3", "p", "figure", "cta", "ul", "ol", "li"] as const;

// ── Construction helpers ──────────────────────────────────────────────────────

/** A run of plain text with no marks and no link. `type:"text"` is the required
 *  discriminator on the generated `Inline` (BLOCKS-10 added the cite atom to the union). */
export function run(text: string): Inline {
  return { type: "text", text };
}

export function headline(inlines: Inline[] = []): Headline {
  return { type: "h2", inlines };
}
export function subheading(inlines: Inline[] = []): Subheading {
  return { type: "h3", inlines };
}
export function paragraph(inlines: RichInline[] = []): Paragraph {
  return { type: "p", inlines };
}
/** A CTA button content node — born empty (no label, no destination), filled in the
 *  editor's CTA form. Renders as a centred brand-primary button once it has both. */
export function cta(label = "", href: string | null = null): Cta {
  return { type: "cta", label, href };
}

/** A brand-new Section: born with its headline slot OCCUPIED but EMPTY (the "Headline"
 *  prompt state, ADR-0024 C-1 / AC-2), empty content, no image. The add-cluster offers
 *  +Subheading · +Paragraph · +Image. Never a wall of controls. */
export function emptySection(): SectionBlock {
  return { type: "section", headline: headline([]), content: [], keep_narrow: false };
}

// ── Slot accessors (read/write a node by its address) ─────────────────────────

/** Read the prose node at `addr`, or undefined if out of range. */
export function getNode(block: SectionBlock, addr: NodeAddr): ProseNode | undefined {
  switch (addr.kind) {
    case "headline":
      return block.headline ?? headline([]);
    case "content": {
      // Neither a cta NOR a list is a prose node (no `inlines` of their own) — return
      // undefined so every inline-editing path (applyTextEdit / applyPaste / caret) safely
      // no-ops at those slots. A list's TEXT is addressed one level down, as an item.
      const n = (block.content ?? [])[addr.index];
      return n && n.type !== "cta" && !isList(n) ? n : undefined;
    }
    case "item":
      return getList(block, addr.index)?.items?.[addr.item];
  }
}

/** Write `node`'s inlines into the node at `addr`, returning a new block. A no-op if
 *  the address is out of range. The node's KIND is preserved (headline stays h2; a
 *  content node keeps whatever it already is — h3 or p), so editing inlines can never
 *  change a node's level. */
export function setNode(block: SectionBlock, addr: NodeAddr, node: ProseNode): SectionBlock {
  const inlines = node.inlines ?? [];
  switch (addr.kind) {
    case "headline":
      // A headline is a heading → text-only; cast away any cite/mark (headings never
      // carry either — a heading node's runs are PlainInline by construction).
      return { ...block, headline: headline(inlines as Inline[]) };
    case "content": {
      const content = block.content ?? [];
      if (addr.index < 0 || addr.index >= content.length) return block;
      const existing = content[addr.index];
      // setNode writes PROSE inlines — neither a cta nor a list carries any, so neither is
      // ever the target of an inline edit (a cta is edited via setCta; a list's text is
      // edited one level down, at an item address). No-op to keep them intact.
      if (existing.type === "cta" || isList(existing)) return block;
      const updated: ContentNode =
        existing.type === "h3"
          ? subheading(inlines as Inline[])
          : paragraph(inlines as RichInline[]);
      const next = content.map((n, i) => (i === addr.index ? updated : n));
      return { ...block, content: next };
    }
    case "item": {
      const target = getList(block, addr.index);
      const items = target?.items ?? [];
      if (!target || addr.item < 0 || addr.item >= items.length) return block;
      const nextItems = items.map((it, i) =>
        i === addr.item ? listItem(inlines as RichInline[]) : it,
      );
      return setListAt(block, addr.index, { ...target, items: nextItems });
    }
  }
}

// ── Inline mark command (AC-9): toggle a mark over a run range ────────────────
//
// PRESERVED from the ADR-0022 model, generalised over the mark (John, 2026-08-01 —
// Italic). Bold and italic are both marks on a run; a link is `href` on a run (all three
// co-occur). We model a node's inlines as a flat run list and operate on a [start, end)
// character range within ONE node, splitting runs at the boundaries so the mark lands on
// exactly the selected characters. Re-applying over a range that already carries the mark
// removes it (toggle).
//
// ONE implementation, parameterised — not a copy per mark. `toggleBold` is the same
// function with `"strong"` bound; adding italic added a vocabulary entry and a caller,
// which is what the mark list being a LIST (rather than a boolean) was always for.

interface CharSpan {
  ch: string;
  marks: CellMark[];
  href: string | null;
  // BLOCKS-10: when set, this span IS a citation-reference atom (the `ch` is the ZWSP
  // placeholder, one caret offset). A cite span carries no marks/href and NEVER merges
  // with a neighbour — it round-trips back to a `CiteInline` on coalesce.
  cite?: string | null;
}

/** Explode a node's runs into per-character spans carrying their marks/href. A cite atom
 *  (BLOCKS-10) becomes ONE span holding the ZWSP + its `cite_id` — so it counts as exactly
 *  one caret offset. Text/plain runs explode per character as before, each with `cite:null`. */
function explode(inlines: readonly (Inline | CiteInline | PlainInline)[]): CharSpan[] {
  const out: CharSpan[] = [];
  for (const inl of inlines) {
    if ((inl as CiteInline).type === "cite") {
      out.push({ ch: CITE_ZWSP, marks: [], href: null, cite: (inl as CiteInline).cite_id });
      continue;
    }
    const t = inl as Inline;
    const marks = (t.marks ?? []) as CellMark[];
    const href = t.href ?? null;
    for (const ch of t.text) out.push({ ch, marks: [...marks], href, cite: null });
  }
  return out;
}

/** Re-merge adjacent TEXT spans with identical marks+href back into runs; a cite span
 *  emits a standalone `CiteInline` atom and breaks any merge (it never joins a text run).
 *  Drops empty text. An empty result is a legal empty node ([]). Returns the rich union. */
function coalesce(spans: CharSpan[]): RichInline[] {
  const out: RichInline[] = [];
  for (const sp of spans) {
    if (sp.cite) {
      out.push({ type: "cite", cite_id: sp.cite } as CiteInline);
      continue;
    }
    // Only merge into a previous TEXT run (a cite atom is opaque — reading it as Inline
    // gives type "cite", so `prevIsText` is false and we start a fresh run after it).
    const prev = out[out.length - 1] as Inline | undefined;
    const prevIsText = !!prev && prev.type === "text";
    const sameMarks =
      prevIsText &&
      (prev!.marks ?? []).length === sp.marks.length &&
      (prev!.marks ?? []).every((m, i) => m === sp.marks[i]);
    const sameHref = prevIsText && (prev!.href ?? null) === sp.href;
    if (prevIsText && sameMarks && sameHref) {
      prev!.text += sp.ch;
    } else {
      const inl: Inline = { type: "text", text: sp.ch };
      if (sp.marks.length) inl.marks = [...sp.marks] as Inline["marks"];
      if (sp.href) inl.href = sp.href;
      out.push(inl);
    }
  }
  return out;
}

/** Toggle `mark` over [start, end) on a single node. If EVERY character in the
 *  range already has it, it is removed (toggle-off); otherwise it is added to the whole
 *  range (AC-9). Marks are independent: toggling italic over a bold range leaves the bold
 *  in place. Out-of-range / empty selections no-op. */
export function toggleMark(
  node: ProseNode,
  start: number,
  end: number,
  mark: CellMark,
): ProseNode {
  const spans = explode(node.inlines ?? []);
  const lo = Math.max(0, Math.min(start, end));
  const hi = Math.min(spans.length, Math.max(start, end));
  if (hi <= lo) return node;
  const slice = spans.slice(lo, hi);
  const allMarked = slice.every((s) => s.marks.includes(mark));
  for (let i = lo; i < hi; i++) {
    const s = spans[i];
    if (allMarked) {
      s.marks = s.marks.filter((m) => m !== mark);
    } else if (!s.marks.includes(mark)) {
      s.marks = [...s.marks, mark];
    }
  }
  // `coalesce` returns the rich union; when the node is a heading its runs are text-only
  // by construction, so the cast to the node's own inline shape is sound at runtime.
  return { ...node, inlines: coalesce(spans) } as ProseNode;
}

/** Whether [start, end) on a node carries `mark` on EVERY character (drives a bubble
 *  control's pressed state). An empty range is "not marked". */
export function rangeHasMark(
  node: ProseNode,
  start: number,
  end: number,
  mark: CellMark,
): boolean {
  const spans = explode(node.inlines ?? []);
  const lo = Math.max(0, Math.min(start, end));
  const hi = Math.min(spans.length, Math.max(start, end));
  if (hi <= lo) return false;
  return spans.slice(lo, hi).every((s) => s.marks.includes(mark));
}

/** Bold — `toggleMark` with `strong` bound. Kept as a named command because the caller
 *  (⌘B / the bubble's B) is about BOLD, not about "a mark". */
export function toggleBold(node: ProseNode, start: number, end: number): ProseNode {
  return toggleMark(node, start, end, "strong");
}
/** Whether [start, end) is entirely bold. */
export function rangeIsBold(node: ProseNode, start: number, end: number): boolean {
  return rangeHasMark(node, start, end, "strong");
}

// ── Inline link command (AC-9): set / clear `href` over a range ───────────────
//
// PRESERVED VERBATIM. A link is the run's `href` (NOT a mark) — so setting a link
// preserves any bold on the range, and bold can be toggled on a linked run. The href
// value is the CALLER's responsibility to validate (link-field uses safeHrefClient);
// an unsafe value never reaches here because the field refuses it first.
export function setLink(
  node: ProseNode,
  start: number,
  end: number,
  href: string | null,
): ProseNode {
  const spans = explode(node.inlines ?? []);
  const lo = Math.max(0, Math.min(start, end));
  const hi = Math.min(spans.length, Math.max(start, end));
  if (hi <= lo) return node;
  for (let i = lo; i < hi; i++) spans[i].href = href && href.length ? href : null;
  return { ...node, inlines: coalesce(spans) } as ProseNode;
}

/** The href covering [start, end) iff a SINGLE href spans the whole range, else null. */
export function rangeHref(node: ProseNode, start: number, end: number): string | null {
  const spans = explode(node.inlines ?? []);
  const lo = Math.max(0, Math.min(start, end));
  const hi = Math.min(spans.length, Math.max(start, end));
  if (hi <= lo) return null;
  const first = spans[lo].href;
  if (!first) return null;
  return spans.slice(lo, hi).every((s) => s.href === first) ? first : null;
}

// ── Text editing primitives (typed input → tree, AC-9) ────────────────────────
//
// PRESERVED VERBATIM. Text is inserted as PLAIN text on a run that inherits the
// neighbouring formatting — the model never interprets typed characters as markup.
// Typing "<b>hi</b>" yields a run whose `text` is the literal "<b>hi</b>" with no
// marks. There is no code path from a typed `<` to a node or mark.

/** Insert `text` at character offset `at` on a node, inheriting the formatting of the
 *  character to the left. The text is stored verbatim — angle brackets are data. */
export function insertText(node: ProseNode, at: number, text: string): ProseNode {
  if (text.length === 0) return node;
  const spans = explode(node.inlines ?? []);
  const pos = Math.max(0, Math.min(at, spans.length));
  const inherit = pos > 0 ? spans[pos - 1] : null;
  const inserted: CharSpan[] = [...text].map((ch) => ({
    ch,
    marks: inherit ? [...inherit.marks] : [],
    href: inherit ? inherit.href : null,
    // BLOCKS-10: typed text NEVER inherits a `cite` — a citation is an atom, and text
    // typed next to it is plain. Inheriting from a cite span would smear the atom over
    // the new characters; force `cite:null` so the atom stays exactly one offset.
    cite: null,
  }));
  spans.splice(pos, 0, ...inserted);
  return { ...node, inlines: coalesce(spans) } as ProseNode;
}

/** Delete the character range [start, end) on a node. */
export function deleteRange(node: ProseNode, start: number, end: number): ProseNode {
  const spans = explode(node.inlines ?? []);
  const lo = Math.max(0, Math.min(start, end));
  const hi = Math.min(spans.length, Math.max(start, end));
  if (hi <= lo) return node;
  spans.splice(lo, hi - lo);
  return { ...node, inlines: coalesce(spans) } as ProseNode;
}

/** Plain text of a node (marks/links discarded) — for the contentEditable projection
 *  and the "non-empty" publish-mirror check (AC-12). A cite atom (BLOCKS-10) contributes
 *  its ZWSP placeholder, so `nodeText().length` == the span count (one offset per atom),
 *  keeping the char-offset model and the projected DOM in agreement. */
export function nodeText(node: ProseNode | Cta | AnyList): string {
  // Neither a cta nor a list is prose — a cta's text is its `label` field, and a list's
  // text lives in its ITEMS (each of which is prose and answers this itself). Returning ""
  // lets callers walk a mixed content list (h3/p/cta/ul) uniformly (e.g. map over content).
  if (node.type === "cta" || isList(node)) return "";
  return (node.inlines ?? [])
    .map((i) => ((i as CiteInline).type === "cite" ? CITE_ZWSP : (i as Inline).text))
    .join("");
}

/** BLOCKS-10: splice a citation-reference atom (one caret offset) at `at` on a PARAGRAPH.
 *  A no-op on a heading — a heading is text-only PlainInline and structurally cannot cite
 *  (BLOCKS-08 AC-5). The atom coalesces without merging, so it lands as exactly one
 *  `CiteInline` between the surrounding text runs. */
export function insertCiteRef(node: ProseNode, at: number, citeId: string): ProseNode {
  // A paragraph or a LIST ITEM can cite — both carry the rich run union. A heading cannot
  // (text-only PlainInline), so it no-ops.
  if (node.type !== "p" && node.type !== "li") return node;
  const spans = explode(node.inlines ?? []);
  const pos = Math.max(0, Math.min(at, spans.length));
  spans.splice(pos, 0, { ch: CITE_ZWSP, marks: [], href: null, cite: citeId });
  return { ...node, inlines: coalesce(spans) };
}

// ── Structural commands — the content list (ADR-0024 amendment 2026-06-25) ────
//
// The Section body is one ordered `content` list of interspersed h3/p nodes. Both
// subheadings AND paragraphs use the SAME ops (insert-at-position / move / remove) —
// "subheadings use paragraph logic." The headline (h2) is the fixed slot; the single
// image is its own slot. The closed `{h3, p}` content vocabulary keeps the hierarchy
// skip-proof (no h4+/h1/second-h2 can enter).

export function hasImage(block: SectionBlock): boolean {
  return block.image != null;
}

/** Insert an empty content node of `kind` (h3 or p) at position `at`, returning the
 *  block and the new node's index (so the editor drops the caret in). `+ Subheading`
 *  and `+ Paragraph` are both this command — inserted where the controls are (AC). */
export function insertContent(
  block: SectionBlock,
  kind: ContentKind,
  at: number,
): { block: SectionBlock; index: number } {
  const content = block.content ?? [];
  const node: ContentNode =
    kind === "h3"
      ? subheading([])
      : kind === "cta"
        ? cta()
        : kind === "ul"
          ? list()
          : paragraph([]);
  const pos = Math.max(0, Math.min(at, content.length));
  const next = [...content.slice(0, pos), node, ...content.slice(pos)];
  return { block: { ...block, content: next }, index: pos };
}

/** Update the CTA content node at `index` (its label / href form). No-op if the index is
 *  out of range or the node there is not a cta — a cta is edited HERE, never through the
 *  prose setNode (it has no inlines). */
export function setCta(block: SectionBlock, index: number, next: Cta): SectionBlock {
  const content = block.content ?? [];
  if (index < 0 || index >= content.length || content[index].type !== "cta") return block;
  return { ...block, content: content.map((n, i) => (i === index ? next : n)) };
}

/** Remove the content node at `index` (its spine Remove, or dissolve-on-blur of an
 *  empty one). No-op on an out-of-range index. */
export function removeContent(block: SectionBlock, index: number): SectionBlock {
  const content = block.content ?? [];
  if (index < 0 || index >= content.length) return block;
  return { ...block, content: content.filter((_, i) => i !== index) };
}

/** Move the content node at `index` one step in `dir` (the spine move-up/down — EVERY
 *  content node, h3 and p alike, is reorderable now). No-op at the ends / out of range. */
export function moveContent(
  block: SectionBlock,
  index: number,
  dir: "up" | "down",
): SectionBlock {
  const content = [...(block.content ?? [])];
  const to = dir === "up" ? index - 1 : index + 1;
  if (index < 0 || index >= content.length || to < 0 || to >= content.length) return block;
  [content[index], content[to]] = [content[to], content[index]];
  return { ...block, content };
}

// ── Enter / split: the continuation is ALWAYS a paragraph ─────────────────────
//
// Enter splits the focused node at the caret. The right-hand remainder is ALWAYS a `p`
// (never a second h2/h3) — so splitting the headline or an h3 caps the heading and
// starts body; splitting a p makes two p. No inline gesture can mint a heading.
//
// INSIDE A LIST the same gesture means the next BULLET, not a paragraph — the one place
// the "remainder is a p" rule bends, and it bends because the author is inside a list and
// Enter is how a list is written. Enter on an EMPTY last bullet LEAVES the list (the
// bullet is dropped and a paragraph opens after it) — the universal way out, and without
// it a list is a room with no door: every Enter would make another empty bullet.
export function splitNode(
  block: SectionBlock,
  addr: NodeAddr,
  at: number,
): { block: SectionBlock; caret: { addr: NodeAddr; offset: number } } {
  const node = getNode(block, addr);
  if (!node) return { block, caret: { addr, offset: at } };
  const spans = explode(node.inlines ?? []);
  const pos = Math.max(0, Math.min(at, spans.length));
  const leftInlines = coalesce(spans.slice(0, pos));
  const rightInlines = coalesce(spans.slice(pos));
  const content = block.content ?? [];

  if (addr.kind === "item") {
    const target = getList(block, addr.index);
    const items = target?.items ?? [];
    if (!target) return { block, caret: { addr, offset: at } };
    // The exit: Enter on an empty LAST bullet drops it and opens a paragraph after the
    // list. Only the last one — an empty bullet in the MIDDLE is a gap the author is
    // typing into, and dislodging the bullets under it would be a structural edit nobody
    // asked for.
    const isEmpty = spans.length === 0;
    const isLast = addr.item === items.length - 1;
    if (isEmpty && isLast) {
      const without = removeListItem(block, addr.index, addr.item);
      // removeListItem drops the whole list when that was its only item — so the paragraph
      // lands AT the list's old index in that case, and after it otherwise.
      const listSurvives = getList(without, addr.index) !== undefined;
      const insertAt = listSurvives ? addr.index + 1 : addr.index;
      const { block: next, index } = insertContent(without, "p", insertAt);
      return { block: next, caret: { addr: contentAddr(index), offset: 0 } };
    }
    // Otherwise: cap this bullet at the caret and open the next one with the remainder.
    const capped = setNode(block, addr, listItem(leftInlines));
    const { block: next, item } = insertListItem(
      capped,
      addr.index,
      addr.item + 1,
      rightInlines,
    );
    return { block: next, caret: { addr: itemAddr(addr.index, item), offset: 0 } };
  }

  if (addr.kind === "content") {
    // Left keeps the node's kind (h3 stays h3); the right is ALWAYS a paragraph.
    const existing = content[addr.index];
    const left: ContentNode =
      existing?.type === "h3"
        ? subheading(leftInlines as Inline[]) // an h3 has no cite/mark runs — text only
        : paragraph(leftInlines);
    const right = paragraph(rightInlines);
    const next = [
      ...content.slice(0, addr.index),
      left,
      right,
      ...content.slice(addr.index + 1),
    ];
    return {
      block: { ...block, content: next },
      caret: { addr: contentAddr(addr.index + 1), offset: 0 },
    };
  }

  // Headline: cap it at the caret, push the remainder into a NEW FIRST content paragraph.
  const blockWithCap = setNode(block, addr, headline(leftInlines as Inline[]));
  const next = [paragraph(rightInlines), ...(blockWithCap.content ?? [])];
  return {
    block: { ...blockWithCap, content: next },
    caret: { addr: contentAddr(0), offset: 0 },
  };
}

// ── Typed-input reduction (the beforeinput → new block + caret commit) ────────
//
// The PURE reduction the SectionEditor's `onBeforeInput` runs: given the whole
// Section, the FOCUSED node address, the current selection range, and the typed text
// (empty = a delete), produce the next block and the caret to restore. Extracted here
// (not buried in the event handler) so the commit→re-render contract is proven in
// vitest-node, not only the slow e2e (PP-14). The surface is a thin caller of this.
//
// `kind`:
//   • "insert"        — type/IME commit `text` at the selection (replacing a range).
//   • "deleteBackward"— Backspace: delete the char before a collapsed caret, or range.
//   • "deleteForward" — Delete: the char after a collapsed caret, or the range.

export interface TextEditCaret {
  addr: NodeAddr;
  offset: number;
}
export interface TextEditResult {
  block: SectionBlock;
  caret: TextEditCaret;
  /** False when the edit is a no-op (e.g. Backspace at node start) — the caller leaves
   *  the DOM/model untouched (the node-merge case is out of scope here). */
  changed: boolean;
}

export function applyTextEdit(
  block: SectionBlock,
  addr: NodeAddr,
  start: number,
  end: number,
  kind: "insert" | "deleteBackward" | "deleteForward",
  text = "",
): TextEditResult {
  const target = getNode(block, addr);
  if (!target) {
    return { block, caret: { addr, offset: start }, changed: false };
  }

  const lo = Math.max(0, Math.min(start, end));
  const hi = Math.max(start, end);
  let next = target;
  let caretOffset = lo;

  if (kind === "insert") {
    if (hi > lo) next = deleteRange(next, lo, hi);
    next = insertText(next, lo, text);
    caretOffset = lo + text.length;
  } else if (kind === "deleteBackward") {
    const [from, to] = hi > lo ? [lo, hi] : [Math.max(0, lo - 1), lo];
    if (from === to) {
      return { block, caret: { addr, offset: lo }, changed: false };
    }
    next = deleteRange(next, from, to);
    caretOffset = from;
  } else {
    const len = nodeText(next).length;
    const [from, to] = hi > lo ? [lo, hi] : [lo, Math.min(len, lo + 1)];
    if (from === to) {
      return { block, caret: { addr, offset: lo }, changed: false };
    }
    next = deleteRange(next, from, to);
    caretOffset = from;
  }

  return {
    block: setNode(block, addr, next),
    caret: { addr, offset: caretOffset },
    changed: true,
  };
}

// ── Paste application (AC-10: pasted paragraphs land as PARAGRAPHS ONLY) ──────
//
// The sanitizer (section-paste) already guarantees the input is `Paragraph[]` — a
// pasted heading flattened to a paragraph, no image, no 2nd-heading path. This
// applies that list at the caret: the FIRST pasted paragraph's runs merge into the
// focused node (so pasting into the headline just lengthens the headline text — it
// can never mint a 2nd h2); any FURTHER pasted paragraphs insert into the `content[]`
// list (as `p` nodes) after the focused element (or at the head of the list when the
// focus is the headline). The Section's heading cardinality is unbreakable by paste.
function inlinesTextLen(inlines: readonly RichInline[]): number {
  // A cite atom (BLOCKS-10) is one caret offset but contributes 0 to the TEXT length
  // used for caret math after a paste (the atom is not typed text).
  return inlines.reduce(
    (n, i) => n + ((i as CiteInline).type === "cite" ? 0 : (i as Inline).text.length),
    0,
  );
}

/** Strip every run to TEXT ONLY (drop marks + href, and drop any cite atom) — the form a
 *  HEADING accepts. Pasting rich content into an h2/h3 keeps the words but never a `strong`,
 *  an `href`, or a citation (BLOCKS-08 AC-8 / BLOCKS-10): a heading run is a `PlainInline`,
 *  so a mark/href/cite would 422 at the edge AND a heading is not a place for one. */
function toPlainRuns(inlines: readonly RichInline[]): Inline[] {
  return inlines
    .filter((i) => (i as CiteInline).type !== "cite")
    .map((i) => ({ type: "text" as const, text: (i as Inline).text }));
}

export function applyPaste(
  block: SectionBlock,
  addr: NodeAddr,
  start: number,
  end: number,
  pasted: Paragraph[],
): { block: SectionBlock; caret: { addr: NodeAddr; offset: number } } {
  const node = getNode(block, addr);
  if (!node) return { block, caret: { addr, offset: start } };

  // AC-8: when the FOCUSED node is a heading (h2/h3), the merged-in pasted runs are
  // flattened to text — a heading can carry no `strong`/`em`/`href` (PlainInline). A
  // paragraph AND a list item both carry the rich vocabulary, so both keep the formatting.
  // Tested on the two heading types rather than `!== "p"`, because that phrasing silently
  // acquired a third meaning the day `li` joined the union — it would have stripped the
  // marks off everything pasted into a bullet, and nothing would have failed.
  const intoHeading = node.type === "h2" || node.type === "h3";

  const spans = explode(node.inlines ?? []);
  const lo = Math.max(0, Math.min(start, end));
  const hi = Math.min(spans.length, Math.max(start, end));
  const prefix = coalesce(spans.slice(0, lo)); // runs before the caret
  const suffix = coalesce(spans.slice(hi)); // runs after the selection

  // No paste content (defensive) — just collapse the selection.
  if (pasted.length === 0) {
    const merged = coalesce([...spans.slice(0, lo), ...spans.slice(hi)]);
    return {
      block: setNode(block, addr, { ...node, inlines: merged } as ProseNode),
      caret: { addr, offset: lo },
    };
  }

  const firstRaw = pasted[0].inlines ?? [];
  const first = intoHeading ? toPlainRuns(firstRaw) : firstRaw;

  // Single pasted paragraph: prefix + paste + suffix all stay on the focused node.
  if (pasted.length === 1) {
    const inlines = [...prefix, ...first, ...suffix];
    return {
      block: setNode(block, addr, { ...node, inlines } as ProseNode),
      caret: { addr, offset: inlinesTextLen(prefix) + inlinesTextLen(first) },
    };
  }

  // Multi-paragraph paste: the focused node keeps prefix + the first pasted paragraph;
  // the middle pasted paragraphs and a final (last-pasted + original suffix) paragraph
  // are inserted into the CONTENT list after the focus (always as `p` — AC-10).
  const head = setNode(block, addr, { ...node, inlines: [...prefix, ...first] } as ProseNode);

  // Pasting several paragraphs INTO A BULLET makes several BULLETS, in the same list —
  // not paragraphs after it. The author is inside a list; a multi-line paste is a list of
  // things. (This is also the only shape that stays inside the vocabulary: a `p` cannot
  // live between two `li`.)
  if (addr.kind === "item") {
    const tail = [
      ...pasted.slice(1, -1).map((p) => p.inlines ?? []),
      [...(pasted[pasted.length - 1].inlines ?? []), ...suffix],
    ];
    let acc = head;
    let lastItem = addr.item;
    tail.forEach((inlines, i) => {
      const r = insertListItem(acc, addr.index, addr.item + 1 + i, inlines as RichInline[]);
      acc = r.block;
      lastItem = r.item;
    });
    return {
      block: acc,
      caret: {
        addr: itemAddr(addr.index, lastItem),
        offset: inlinesTextLen(pasted[pasted.length - 1].inlines ?? []),
      },
    };
  }
  const middle = pasted.slice(1, -1).map((p) => paragraph(p.inlines ?? []));
  const lastInlines = [...(pasted[pasted.length - 1].inlines ?? []), ...suffix];
  const inserted = [...middle, paragraph(lastInlines)];

  const content = head.content ?? [];
  const at = addr.kind === "content" ? addr.index + 1 : 0;
  const nextContent = [...content.slice(0, at), ...inserted, ...content.slice(at)];
  const caretIndex = at + inserted.length - 1;
  return {
    block: { ...head, content: nextContent },
    caret: {
      addr: contentAddr(caretIndex),
      offset: inlinesTextLen(pasted[pasted.length - 1].inlines ?? []),
    },
  };
}

// ── Figure commands (the image slot — reuses BLOCKS-04, now a single named slot) ──
//
// A Section figure is a media-library REFERENCE — `media_id` only, never bytes
// (AC-6). It is ALWAYS a float (ADR-0023 ⟐); `placement` is the Pointer L/R side and
// `float_width` the desktop author width. The model is the only place a figure is
// constructed, so the closed vocabulary is airtight: placement ∈ {float-left,
// float-right}, float_width ∈ {300,400,600} (mirrors the backend Literal — DOD-2).
// Under C the image is a SINGLE slot (≤1) — there is no index; the offer disappears
// once set.

export const FLOAT_WIDTHS = [300, 400, 600] as const;
export type FloatWidth = (typeof FLOAT_WIDTHS)[number];
export const FLOAT_PLACEMENTS = ["float-left", "float-right"] as const;
export type FloatPlacement = (typeof FLOAT_PLACEMENTS)[number];

/** Force any value to a valid FloatWidth, defaulting to 400 — the ONE closed-set check
 *  for this field (BLOCKS-06: a hand-duplicated copy of this exact ternary is what let a
 *  legitimate 300 choice go unrecognized in two places at once and had to be fixed twice
 *  in one PR). `normalizeFigure` below and section-render's `renderFigureNode` both call
 *  this rather than re-deriving it. */
export function coerceFloatWidth(value: unknown): FloatWidth {
  return value === 300 || value === 600 ? value : 400;
}

/** Bounds mirror — the BLOCKS-01 edge contract (schemas/blocks.MAX_ALT_LEN). The
 *  insert gate refuses an empty/blank or over-300 alt with an own-UI message. */
export const MAX_FIGURE_ALT_LEN = 300;

export interface FigureInsert {
  media_id: string;
  alt: string;
  placement?: FloatPlacement;
  float_width?: FloatWidth;
}

export type FigureInsertResult =
  | { ok: true; figure: FigureNode }
  | { ok: false; message: string };

/** The alt gate (AC-6): build a FigureNode from a media reference + alt, or REFUSE
 *  with an own-UI message. No media_id, no insert; no (non-blank) alt, no insert; an
 *  over-300 alt is refused (not truncated). This is the single construction path for a
 *  figure — a figure cannot enter the tree without a valid alt + a real media ref. */
export function insertFigure(input: FigureInsert): FigureInsertResult {
  const mediaId = (input.media_id ?? "").trim();
  if (mediaId.length === 0) {
    return { ok: false, message: "Choose an image to insert." };
  }
  const alt = (input.alt ?? "").trim();
  if (alt.length === 0) {
    return { ok: false, message: "Alt text is required — describe the image before inserting." };
  }
  if (alt.length > MAX_FIGURE_ALT_LEN) {
    return {
      ok: false,
      message: `Alt text is too long (${alt.length}/${MAX_FIGURE_ALT_LEN} characters).`,
    };
  }
  const figure: FigureNode = {
    type: "figure",
    media_id: mediaId,
    alt,
    placement: input.placement ?? "float-right",
    float_width: input.float_width ?? 400,
  };
  return { ok: true, figure };
}

/** Set the Section's single image slot (AC-6). Returns the unchanged block + the
 *  refusal on a failed alt gate (the figure never lands). Replaces any existing image
 *  (the editor only offers +Image when none exists, but set-replaces is idempotent). */
export function setImage(
  block: SectionBlock,
  input: FigureInsert,
): { block: SectionBlock; result: FigureInsertResult } {
  const result = insertFigure(input);
  if (!result.ok) return { block, result };
  return { block: { ...block, image: result.figure }, result };
}

// The float's own edits (side, width, caption, remove) live in ./section-figure (BACKLOG-0372: this
// file is past its 0233 ceiling); re-exported, so every import path stays.
export {
  removeImage,
  setImageCaption,
  setImagePlacement,
  setImageWidth,
} from "./section-figure";

// ── Dissolve-on-blur: empty content nodes don't persist ───────────────────────
//
// An emptied content node (h3 or p) removes itself on blur (no ghost slots). The
// REQUIRED headline never dissolves — an empty headline returns to the prompt state
// and feeds the publish gate. The editor calls this on blur of the Section.
function isEmptyNode(node: ProseNode | undefined): boolean {
  return !node || nodeText(node).trim().length === 0;
}

/** A cta is "empty" (dissolves on blur, like an empty paragraph) only when it carries
 *  NEITHER a label NOR a destination — a just-added cta the author left untouched. A cta
 *  with either filled persists (they're mid-authoring; render drops it until it has both). */
function isEmptyCta(node: Cta): boolean {
  return (node.label ?? "").trim().length === 0 && !(node.href ?? "").trim();
}

export function pruneEmptyOptionals(block: SectionBlock): SectionBlock {
  const content = block.content ?? [];
  // A list prunes at BOTH altitudes: empty bullets go, and a list left with none goes with
  // them (the same rule an empty paragraph obeys, applied one level down). Pruning items
  // first is what makes the second test meaningful — a list of three empty bullets is an
  // empty list, not a list with content.
  const pruned = content.map((n) => {
    if (!isList(n)) return n;
    const items = n.items ?? [];
    const keptItems = items.filter((it) => !isEmptyNode(it));
    // Identity preserved when nothing was dropped: pruneEmptyOptionals runs on every blur,
    // and a fresh object each time would report a change that isn't one — an autosave for
    // clicking away from an untouched list.
    return keptItems.length === items.length ? n : { ...n, items: keptItems };
  });
  const kept = pruned.filter((n) =>
    n.type === "cta"
      ? !isEmptyCta(n)
      : isList(n)
        ? (n.items ?? []).length > 0
        : !isEmptyNode(n),
  );
  const changed = kept.length !== content.length || kept.some((n, i) => n !== content[i]);
  if (!changed) return block;
  return { ...block, content: kept };
}

// ── Old-shape coercion (defensive load + save boundary) ───────────────────────
//
// A Section authored before the C-pivot is a flat `{type:'section', nodes:[...]}`.
// The named-field backend rejects `nodes` (extra="forbid" → 422). A stale persisted
// draft (localStorage) or a legacy DB page can still carry that shape, so we coerce
// it to the content model — at LOAD (so the editor renders it) and again at the SAVE
// boundary (so a stale block can never reach the server). Mirrors the backend's
// `migrate_flat_section`: first h2→headline, h3/p→content[] in source order, first
// figure→image; extras dropped. Also upgrades the interim C draft (subheading?+paragraphs[]).
//
// It ALSO normalizes the figure of an already-new-shape section: a figure whose
// REQUIRED `placement` is absent (a stale draft, an old figure cast raw) would 422
// (`image.placement` missing — float_width has a default, placement does not). We force
// placement + float_width to valid values, so no image can ever reach the server
// missing a required field. A clean new-shape section with a valid image is unchanged.

/** Force a (possibly stale) cta content node to a valid `Cta`. `label` is a string (empty
 *  at save is legal — the schema defaults it), `href` a non-empty string or null. The href
 *  is passed through like a paragraph run's href (cleanInlines) — the backend `safe_href`
 *  edge is the authority; the CTA form pre-validates on the client. */
/** Force a (possibly stale) list node to a valid `ListNode`: every item cleaned to the rich
 *  run vocabulary, anything that isn't an object dropped. An items-less list survives as an
 *  empty list here (legal at save) and is pruned on blur — coercion's job is validity, not
 *  editorial judgement. */
function cleanList(raw: unknown): AnyList {
  const r = (raw ?? {}) as { type?: unknown; items?: unknown };
  const items = Array.isArray(r.items) ? r.items : [];
  return {
    type: r.type === "ol" ? "ol" : "ul",
    items: items
      .filter((it): it is { inlines?: unknown } => !!it && typeof it === "object")
      .map((it) => listItem(cleanInlines(it.inlines))),
  };
}

function cleanCta(raw: unknown): Cta {
  const r = (raw ?? {}) as { label?: unknown; href?: unknown };
  const label = typeof r.label === "string" ? r.label : "";
  const href = typeof r.href === "string" && r.href.length > 0 ? r.href : null;
  return { type: "cta", label, href };
}

/** Force a (possibly partial / stale) figure to a complete, valid FigureNode — or null
 *  if it lacks a real media reference + alt (an incomplete image is dropped rather than
 *  sent as `media_id:""`, which 422s on min_length). `placement` (REQUIRED, no default)
 *  is forced to a valid side; `float_width` to a valid width. */
function normalizeFigure(raw: unknown): FigureNode | null {
  const f = (raw ?? {}) as Partial<FigureNode>;
  const media_id = typeof f.media_id === "string" ? f.media_id.trim() : "";
  const alt = typeof f.alt === "string" ? f.alt.trim() : "";
  if (!media_id || !alt) return null; // incomplete → drop (re-insert via the alt-gate)
  return {
    type: "figure",
    media_id,
    alt,
    placement: f.placement === "float-left" ? "float-left" : "float-right",
    float_width: coerceFloatWidth(f.float_width),
    // BACKLOG-0372 — the caption survives a load (dropping it here deleted it on the next save).
    ...(typeof f.caption === "string" && f.caption.trim() ? { caption: f.caption.trim() } : {}),
  };
}

/** Produce a guaranteed-valid Section from ANY historical shape — the old flat
 *  `nodes[]`, the interim C `subheading?`+`paragraphs[]`, or the current `content[]` —
 *  into the current `content` model. Every constraint (inline text non-empty, figure
 *  placement/width, content closed to h3/p) is satisfied, so a coerced Section can never
 *  422 at the API edge, whatever stale state it came from. */
function normalizeSection(s: {
  nodes?: unknown;
  headline?: unknown;
  subheading?: unknown; // interim C shape
  paragraphs?: unknown; // interim C shape
  content?: unknown; // current shape
  image?: unknown;
  keep_narrow?: unknown;
  anchor?: unknown;
  eyebrow?: unknown;
}): SectionBlock {
  let headInlines: unknown;
  const content: ContentNode[] = [];
  let figRaw: unknown;

  // Push a content node, keeping only the closed {h3, p, cta} vocabulary (anything else → p).
  // A subheading (h3) is a heading → TEXT ONLY (cleanPlainInlines, AC-5); a paragraph (p)
  // keeps the rich inline vocabulary (marks + href); a cta keeps its label + href.
  const push = (raw: {
    type?: unknown;
    inlines?: unknown;
    label?: unknown;
    href?: unknown;
    items?: unknown;
  }) => {
    if (raw.type === "h3") content.push({ type: "h3", inlines: cleanPlainInlines(raw.inlines) });
    else if (raw.type === "cta") content.push(cleanCta(raw));
    else if (raw.type === "ul" || raw.type === "ol") content.push(cleanList(raw));
    else content.push({ type: "p", inlines: cleanInlines(raw.inlines) });
  };

  if (Array.isArray(s.nodes)) {
    // Old flat shape: first h2→headline; h3/p→content in source order; first figure→image.
    let headSet = false;
    for (const raw of s.nodes) {
      if (!raw || typeof raw !== "object") continue;
      const n = raw as { type?: string; inlines?: unknown };
      if (n.type === "h2") {
        if (!headSet) {
          headInlines = n.inlines;
          headSet = true;
        }
      } else if (n.type === "h3" || n.type === "p") {
        push(n);
      } else if (n.type === "figure" && figRaw === undefined) {
        figRaw = raw;
      }
    }
  } else if (Array.isArray(s.content)) {
    // Current shape: clean each content node, preserving its h3/p kind in order.
    headInlines = (s.headline as { inlines?: unknown } | undefined)?.inlines;
    for (const raw of s.content) {
      if (!raw || typeof raw !== "object") continue;
      push(raw as { type?: unknown; inlines?: unknown; label?: unknown; href?: unknown });
    }
    figRaw = s.image;
  } else {
    // Interim C shape (a stale draft): subheading? then paragraphs[] → content in that order.
    headInlines = (s.headline as { inlines?: unknown } | undefined)?.inlines;
    const sub = s.subheading as { inlines?: unknown } | null | undefined;
    if (sub != null) push({ type: "h3", inlines: sub.inlines });
    if (Array.isArray(s.paragraphs)) {
      for (const p of s.paragraphs) push({ type: "p", inlines: (p as { inlines?: unknown })?.inlines });
    }
    figRaw = s.image;
  }

  return {
    type: "section",
    // The headline (h2) is a heading → TEXT ONLY (cleanPlainInlines, AC-5): a legacy h2
    // run that carried a mark/href is reduced to its words, never sent as a mark/href.
    headline: { type: "h2", inlines: cleanPlainInlines(headInlines) },
    content,
    image: normalizeFigure(figRaw),
    // keep_narrow (John, 2026-08-14/15) — THIS RETURN was the bug: every field a Section carries
    // has to be threaded through here, and this one wasn't, so every normalize pass (on load AND
    // before every save) reverted the toggle. Coerced to a real boolean: legacy data that predates
    // the field (undefined) must read as "off" (the schema's default), not `undefined`.
    keep_narrow: s.keep_narrow === true,
    // 0416/0421 — kept like keep_narrow (a forgotten field is erased on save); a bad anchor, a blank eyebrow dropped.
    ...(isSectionAnchor(s.anchor) ? { anchor: s.anchor } : {}),
    ...sectionEyebrowKey(s.eyebrow),
  };
}

export function coerceSectionBlocks<T extends { type: string }>(blocks: T[]): T[] {
  if (!Array.isArray(blocks)) return blocks;
  return blocks.map((b) =>
    b && b.type === "section"
      ? (normalizeSection(b as Parameters<typeof normalizeSection>[0]) as unknown as T)
      : b,
  );
}

// ── Publish-completeness mirror (AC-12) ───────────────────────────────────────
//
// MIRRORS the server publish-gate (`first_incomplete_section_index` /
// `_section_is_complete` in schemas/blocks.py) so the editor can show the standing
// incompleteness signifier AT SAVE — the same rule, once on each side (the server is
// the authority; this is the client mirror for the message, FORMS-02). A Section is
// complete iff EITHER it carries a complete CTA (which stands alone), OR it carries ≥1
// non-empty paragraph, list item or subheading. The HEADLINE IS OPTIONAL (ADR-0092,
// John 2026-09-08): prose that continues after a page-level image, quote or gallery is a
// headless Section. The server took that ruling in 0.9.50-hotfix.1/.2; this mirror did not,
// so for sixteen releases the editor greyed out Publish on pages the server would accept
// (BACKLOG-0225). Keep the two in step — the server is the authority.

export function sectionIsComplete(block: SectionBlock): boolean {
  // A complete CTA (label AND destination) stands alone — a hero/CTA section is
  // publishable on the button with NO headline and NO prose (John, 2026-07-04). Mirrors
  // the server short-circuit.
  const hasCompleteCta = (block.content ?? []).some(
    (n) => n.type === "cta" && (n.label ?? "").trim().length > 0 && !!n.href,
  );
  if (hasCompleteCta) return true;
  // Otherwise the body contract: ≥1 non-empty paragraph, list item (John, 2026-08-01) or
  // subheading (ADR-0092 hotfix.2 — an h3 renders; it is not nothing). No headline needed
  // (ADR-0092). Mirrors the server's `_section_is_complete`.
  return (block.content ?? []).some((n) =>
    isList(n)
      ? (n.items ?? []).some((it) => nodeText(it).trim().length > 0)
      : (n.type === "p" || n.type === "h3") && nodeText(n).trim().length > 0,
  );
}

/** Index of the first incomplete Section in a page's outer block stack, or null.
 *  Mirrors the server's `first_incomplete_section_index(blocks)`. The editor uses
 *  it only as a boolean (null ⇒ all sections complete) to drive the generic publish
 *  gate — a disabled Publish option plus the standing "Finish every section before
 *  publishing" hint. It no longer names the offending Section (John, 2026-06-26). */
export function firstIncompleteSectionIndex(
  blocks: { type: string }[],
): number | null {
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.type === "section" && !sectionIsComplete(b as SectionBlock)) return i;
  }
  return null;
}
