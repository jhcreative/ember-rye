// Facts block model + helpers (BACKLOG-0506). A FactsBlock holds ordered rows, each a label and
// one or more values (text, an optional link). Types come from the generated contract (DOD-2).

import type { components } from "../api/types.gen";
import { safeHrefClient } from "./href-client";

export type FactsBlock = components["schemas"]["FactsBlock"];
export type FactRow = components["schemas"]["FactRow"];
export type FactValue = components["schemas"]["FactValue"];

export function emptyFactsBlock(): FactsBlock {
  // Born with one empty row to fill, so the author starts typing rather than hunting for "Add".
  return { type: "facts", rows: [emptyFactRow()] };
}

export function emptyFactRow(): FactRow {
  return { label: "", values: [{ text: "" }] };
}

// ── Row ops (add / remove / move / update) ────────────────────────────────────

export function addRow(block: FactsBlock): FactsBlock {
  return { ...block, rows: [...(block.rows ?? []), emptyFactRow()] };
}

export function removeRow(block: FactsBlock, index: number): FactsBlock {
  const rows = (block.rows ?? []).slice();
  if (index < 0 || index >= rows.length) return block;
  rows.splice(index, 1);
  return { ...block, rows };
}

export function moveRow(
  block: FactsBlock,
  index: number,
  dir: "up" | "down",
): FactsBlock {
  const rows = (block.rows ?? []).slice();
  const target = dir === "up" ? index - 1 : index + 1;
  if (index < 0 || index >= rows.length || target < 0 || target >= rows.length)
    return block;
  [rows[index], rows[target]] = [rows[target], rows[index]];
  return { ...block, rows };
}

export function updateRow(
  block: FactsBlock,
  index: number,
  row: FactRow,
): FactsBlock {
  const rows = (block.rows ?? []).slice();
  if (index < 0 || index >= rows.length) return block;
  rows[index] = row;
  return { ...block, rows };
}

// ── Values within a row ───────────────────────────────────────────────────────

export function addValue(row: FactRow): FactRow {
  return { ...row, values: [...row.values, { text: "" }] };
}

export function removeValue(row: FactRow, index: number): FactRow {
  if (row.values.length <= 1) return row; // a row keeps one value; remove the row instead
  return { ...row, values: row.values.filter((_, i) => i !== index) };
}

export function updateValue(
  row: FactRow,
  index: number,
  value: FactValue,
): FactRow {
  return {
    ...row,
    values: row.values.map((v, i) => (i === index ? value : v)),
  };
}

/** The href problem to show under a value's Link field, or undefined (blank is "no link"). */
export function valueHrefError(value: FactValue): string | undefined {
  const res = safeHrefClient(value.href);
  return res.ok ? undefined : res.message;
}

// ── Held back (PQ-21) ─────────────────────────────────────────────────────────
// The server refuses a row without a label, a value without text, and an unsafe link. A block
// with any of them is held in the editor and left out of the save, so autosave never 422s.
export function factsHeldBackReason(block: FactsBlock): string | null {
  for (const row of block.rows ?? []) {
    if (
      !row.label.trim() ||
      row.values.length === 0 ||
      row.values.some((v) => !v.text.trim())
    ) {
      return "Not saved yet: give every row a label and every value some text.";
    }
    if (row.values.some((v) => valueHrefError(v)))
      return "Not saved yet: fix the link marked below.";
  }
  return null;
}
