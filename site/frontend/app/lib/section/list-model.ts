// The Section's two LISTS — `ul` (bulleted) and `ol` (numbered) — and the commands that work
// inside one. Split out of section-model.ts on its seam (BACKLOG-0340, 2026-10-04) when the
// numbered list joined: the two lists are one shape (`{type, items: ListItem[]}`) with a
// different literal tag, so every command here serves both and none of them asks which.
//
// `ol` is its own `type`, not a flag on `ul`, exactly as ListNode's docstring anticipated: a
// numbered list makes a claim (sequence, or rank) a bulleted one does not, so the renderer's tag
// stays a fixed literal per node type and the union stays exhaustive. The author switches
// between them on the list's rail (`setListKind`), keeping the items — never a sixth foot offer
// (PQ-27).
//
// The list ITEM is prose (it carries a paragraph's rich run vocabulary), so the inline-editing
// core in section-model.ts serves a bullet without knowing what a list is. These commands work
// one level up: the items themselves.

import type { components } from "../api/types.gen";

type SectionBlock = components["schemas"]["SectionBlock"];
type RichInline = components["schemas"]["Inline"] | components["schemas"]["CiteInline"];
export type ListNode = components["schemas"]["ListNode"];
export type OrderedListNode = components["schemas"]["OrderedListNode"];
export type ListItem = components["schemas"]["ListItem"];
/** Either list. One shape, two tags. */
export type AnyList = ListNode | OrderedListNode;
export type ListKind = AnyList["type"];

/** True for a bulleted OR a numbered list — the one question most callers ask. */
export function isList(n: { type?: string } | null | undefined): n is AnyList {
  return !!n && (n.type === "ul" || n.type === "ol");
}

/** One `<li>` — a paragraph's twin at list altitude (same rich run vocabulary). */
export function listItem(inlines: RichInline[] = []): ListItem {
  return { type: "li", inlines };
}

/** A list, bulleted by default. Born with ONE empty item, never zero: an author who asks for a
 *  list is asking for a bullet to type into, and a list with no items has nothing to focus —
 *  the caret would have nowhere to land and the control would read as having failed. */
export function list(items: ListItem[] = [listItem()], kind: ListKind = "ul"): AnyList {
  return { type: kind, items };
}

/** The list at content `index`, or undefined if that slot holds something else. */
export function getList(block: SectionBlock, index: number): AnyList | undefined {
  const n = (block.content ?? [])[index];
  return isList(n) ? n : undefined;
}

/** Write a whole list back into content `index`. No-op if that slot is not a list. */
export function setList(block: SectionBlock, index: number, next: AnyList): SectionBlock {
  const content = block.content ?? [];
  if (index < 0 || index >= content.length || !isList(content[index])) return block;
  return { ...block, content: content.map((n, i) => (i === index ? next : n)) };
}

/** Switch the list at content `index` between bulleted and numbered, keeping every item. No-op
 *  when the slot is not a list, or already that kind (identity preserved, so no false save). */
export function setListKind(block: SectionBlock, index: number, kind: ListKind): SectionBlock {
  const target = getList(block, index);
  if (!target || target.type === kind) return block;
  return setList(block, index, { type: kind, items: target.items ?? [] });
}

// ── List item commands (one level below the content list) ────────────────────
//
// The list itself still reorders and removes as ONE content node (moveContent /
// removeContent) — a list is a unit of body, like a paragraph. These operate INSIDE it.
//
// PER-ITEM REORDER (2026-09-10, John). It was asked for — an author could not rearrange
// bullets, while `moveCitation` and `moveQuestion` had been doing exactly that for their own
// items all along. The control lives on the FOCUSED item's rail, which already exists and is
// already per-element, so no list grows five sets of arrows.

/** Insert an empty item at `at` in the list at content `index`, returning the block and
 *  the new item's position (so the editor drops the caret in). No-op if not a list. */
export function insertListItem(
  block: SectionBlock,
  index: number,
  at: number,
  inlines: RichInline[] = [],
): { block: SectionBlock; item: number } {
  const target = getList(block, index);
  if (!target) return { block, item: at };
  const items = target.items ?? [];
  const pos = Math.max(0, Math.min(at, items.length));
  const next = [...items.slice(0, pos), listItem(inlines), ...items.slice(pos)];
  return { block: setList(block, index, { ...target, items: next }), item: pos };
}

/** Remove the item at `item` from the list at content `index`. Removing the LAST item
 *  removes the whole list — an empty list renders nothing and has nothing to focus, so
 *  leaving one behind would be an invisible node the author cannot see or delete. */
export function removeListItem(block: SectionBlock, index: number, item: number): SectionBlock {
  const target = getList(block, index);
  if (!target) return block;
  const items = target.items ?? [];
  if (item < 0 || item >= items.length) return block;
  const next = items.filter((_, i) => i !== item);
  if (next.length === 0) {
    return { ...block, content: (block.content ?? []).filter((_, i) => i !== index) };
  }
  return setList(block, index, { ...target, items: next });
}

/** Move the item at `item` one step in `dir` INSIDE the list at content `index`.
 *
 *  A swap, not a splice, so the list's length never changes and every other item keeps its
 *  position — the same shape `moveContent`, `moveQuestion` and `moveCitation` all use, which
 *  is what lets the editor restore the caret by simply following the moved index.
 *
 *  No-op at the ends and on any out-of-range address. The rail disables the arrow rather than
 *  relying on this, but a model function that silently did the wrong thing at a boundary would
 *  be a worse defect than a disabled button. */
export function moveListItem(
  block: SectionBlock,
  index: number,
  item: number,
  dir: "up" | "down",
): SectionBlock {
  const target = getList(block, index);
  if (!target) return block;
  const items = [...(target.items ?? [])];
  const to = dir === "up" ? item - 1 : item + 1;
  if (item < 0 || item >= items.length || to < 0 || to >= items.length) return block;
  [items[item], items[to]] = [items[to], items[item]];
  return setList(block, index, { ...target, items });
}
