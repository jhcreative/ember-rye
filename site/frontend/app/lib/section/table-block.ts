// Content table model + helpers (BACKLOG-0340). Types re-exported from the generated contract
// (DOD-2, no hand-mirror). Every op keeps the table RECTANGULAR — the backend 422s a ragged
// row, so the editor never makes one: adding a column adds a cell to every row, removing one
// removes that cell from every row.
//
// CELL EDITING reuses the Section's prose surface through a bridge (primitives over
// duplication): a cell is shown to a `variant="prose"` SectionEditor as a one-paragraph
// Section (`cellAsSection`) and read back with `sectionToCell`, which folds any paragraphs
// the author split with Enter back into one run list. Marks, links and cite atoms therefore
// work in a cell with no table-specific editing code.

import type { components } from "../api/types.gen";

export type TableBlock = components["schemas"]["TableBlock"];
export type TableRow = components["schemas"]["TableRow"];
export type TableCell = components["schemas"]["TableCell"];
export type CellNote = components["schemas"]["CellNote"];
type NoteNode = NonNullable<CellNote["content"]>[number];
type SectionBlock = components["schemas"]["SectionBlock"];
type RichInline = components["schemas"]["Inline"] | components["schemas"]["CiteInline"];
type CellRun = NonNullable<TableCell["inlines"]>[number];
/** BACKLOG-0376 — a TABLE CELL's mark vocabulary: the paragraph's two plus `label` (a terse
 *  category term on its own line), read from the generated `CellInline` (DOD-2). Only the cell
 *  editor offers it; section-model's mark commands take either vocabulary, so a paragraph can
 *  never be handed a label by a caller that does not ask for one. A cell's `label` rides the
 *  same run (`coalesce`): the generated paragraph `Inline` names only strong/em. */
export type CellMark = NonNullable<components["schemas"]["CellInline"]["marks"]>[number];

/** Mirrors the backend caps (schemas/content_blocks.py) so the editor disables "+ Column" /
 *  "+ Row" at the ceiling instead of letting a save 422. The backend stays the authority. */
export const MAX_TABLE_COLUMNS = 8;
export const MAX_TABLE_ROWS = 100;
/** A cell's run cap (the paragraph's MAX_INLINES_PER_NODE); the bridge clamps to it. */
export const MAX_CELL_RUNS = 200;
/** BACKLOG-0374 — a cell note's caps, mirrored from schemas/content_blocks.py. */
export const MAX_CELL_NOTE_LABEL_LEN = 40;
export const MAX_CELL_NOTE_TITLE_LEN = 120;
export const MAX_CELL_NOTE_NODES = 20;
export const MAX_TABLE_NOTES = 20;
/** What a note's body foot offers: + Paragraph and + List, the callout's (Numbered on the rail). */
export const NOTE_OFFERS = ["p", "ul"] as const;

const emptyCell = (): TableCell => ({ inlines: [] });
const emptyRow = (width: number): TableRow => ({
  cells: Array.from({ length: width }, emptyCell),
});

/** Born 2 × 2 with an empty caption and empty labels: incomplete, so it is held back from the
 *  save (PQ-21) and flagged until the author names it — never a placeholder word that could
 *  reach the public page. */
export function emptyTableBlock(): TableBlock {
  return {
    type: "table",
    caption: "",
    columns: ["", ""],
    row_headers: false,
    density: "default",
    rows: [emptyRow(2), emptyRow(2)],
  };
}

export function isTableBlock(block: { type: string }): block is TableBlock {
  return block.type === "table";
}

/** A caption and a label on every column: what 0340 requires. */
export function isTableNamed(block: TableBlock): boolean {
  const cols = block.columns ?? [];
  return (block.caption ?? "").trim().length > 0 && cols.length > 0 && cols.every((c) => c.trim().length > 0);
}

/** BACKLOG-0374 — every note has a label (its button's name) and a title (its dialog's). */
export function areNotesComplete(block: TableBlock): boolean {
  return (block.rows ?? []).every((r) =>
    (r.cells ?? []).every(
      (c) => !c.note || ((c.note.label ?? "").trim().length > 0 && (c.note.title ?? "").trim().length > 0),
    ),
  );
}

/** The backend's required fields: a caption, a label on every column, and every note named. */
export function isTableComplete(block: TableBlock): boolean {
  return isTableNamed(block) && areNotesComplete(block);
}

export function setColumnLabel(block: TableBlock, col: number, label: string): TableBlock {
  const cols = block.columns ?? [];
  if (col < 0 || col >= cols.length) return block;
  return { ...block, columns: cols.map((c, i) => (i === col ? label : c)) };
}

export function addColumn(block: TableBlock): TableBlock {
  const cols = block.columns ?? [];
  if (cols.length >= MAX_TABLE_COLUMNS) return block;
  return {
    ...block,
    columns: [...cols, ""],
    rows: (block.rows ?? []).map((r) => ({ cells: [...(r.cells ?? []), emptyCell()] })),
  };
}

/** Remove a column and its cell in every row. The last column stays (a table has ≥ 1). */
export function removeColumn(block: TableBlock, col: number): TableBlock {
  const cols = block.columns ?? [];
  if (cols.length <= 1 || col < 0 || col >= cols.length) return block;
  return {
    ...block,
    columns: cols.filter((_, i) => i !== col),
    rows: (block.rows ?? []).map((r) => ({ cells: (r.cells ?? []).filter((_, i) => i !== col) })),
  };
}

export function addRow(block: TableBlock): TableBlock {
  const rows = block.rows ?? [];
  if (rows.length >= MAX_TABLE_ROWS) return block;
  return { ...block, rows: [...rows, emptyRow((block.columns ?? []).length)] };
}

export function removeRow(block: TableBlock, row: number): TableBlock {
  const rows = block.rows ?? [];
  if (row < 0 || row >= rows.length) return block;
  return { ...block, rows: rows.filter((_, i) => i !== row) };
}

export function moveRow(block: TableBlock, row: number, dir: "up" | "down"): TableBlock {
  const rows = [...(block.rows ?? [])];
  const to = dir === "up" ? row - 1 : row + 1;
  if (row < 0 || row >= rows.length || to < 0 || to >= rows.length) return block;
  [rows[row], rows[to]] = [rows[to], rows[row]];
  return { ...block, rows };
}

export function setCell(block: TableBlock, row: number, col: number, cell: TableCell): TableBlock {
  const rows = block.rows ?? [];
  if (row < 0 || row >= rows.length || col < 0 || col >= (block.columns ?? []).length) return block;
  return {
    ...block,
    rows: rows.map((r, i) =>
      i === row ? { cells: (r.cells ?? []).map((c, j) => (j === col ? cell : c)) } : r,
    ),
  };
}

// ── A cell's note (BACKLOG-0374) ─────────────────────────────────────────────────────────

/** Born with no label and no title (held back and flagged until both are written — PQ-21; never
 *  a placeholder word that could reach the page) and one empty paragraph for the caret. */
export function emptyCellNote(): CellNote {
  return { label: "", title: "", content: [{ type: "p", inlines: [] }] };
}

export function countNotes(block: TableBlock): number {
  return (block.rows ?? []).reduce((n, r) => n + (r.cells ?? []).filter((c) => c.note).length, 0);
}

/** Set (or with `null`, remove) a cell's note. A new note past MAX_TABLE_NOTES is refused. */
export function setCellNote(block: TableBlock, row: number, col: number, note: CellNote | null): TableBlock {
  const rows = block.rows ?? [];
  const cell = rows[row]?.cells?.[col];
  if (!cell || col >= (block.columns ?? []).length) return block;
  if (note && !cell.note && countNotes(block) >= MAX_TABLE_NOTES) return block;
  const { note: _drop, ...rest } = cell;
  void _drop;
  return setCell(block, row, col, note ? { ...rest, note } : rest);
}

/** Write a cell's own words (the prose bridge's read-back) and keep everything else it carries:
 *  its note survives an edit of the text beside it. */
export function editCellWords(block: TableBlock, row: number, col: number, words: TableCell): TableBlock {
  const cell = block.rows?.[row]?.cells?.[col];
  return setCell(block, row, col, { ...(cell ?? {}), inlines: words.inlines ?? [] });
}

/** A note's body as the headless Section the prose surface edits (the callout's bridge). */
export function noteAsSection(note: CellNote): SectionBlock {
  return {
    type: "section",
    headline: { type: "h2", inlines: [] },
    content: (note.content ?? []) as SectionBlock["content"],
    keep_narrow: false,
  };
}

/** Read a note's body back: only p / ul / ol, capped like the backend. */
export function sectionToNote(note: CellNote, section: SectionBlock): CellNote {
  const content = (section.content ?? []).filter(
    (n): n is NoteNode => n.type === "p" || n.type === "ul" || n.type === "ol",
  );
  return { ...note, content: content.slice(0, MAX_CELL_NOTE_NODES) };
}

/** A cell's visible text for the grid preview (a cite shows as its marker placeholder "[·]"). */
export function cellText(cell: TableCell | undefined): string {
  return (cell?.inlines ?? [])
    .map((r) => ((r as { type?: string }).type === "cite" ? "[·]" : (r as { text?: string }).text ?? ""))
    .join("");
}

/** BACKLOG-0376 — a closed cell's preview in the grid: its runs as text, each `label` run
 *  flagged so the grid can set it on its own line, as the page will. */
export function cellPreview(cell: TableCell | undefined): { text: string; label: boolean }[] {
  const out: { text: string; label: boolean }[] = [];
  for (const r of cell?.inlines ?? []) {
    const isCite = (r as { type?: string }).type === "cite";
    const text = isCite ? "[·]" : ((r as { text?: string }).text ?? "");
    const label = !isCite && ((r as { marks?: readonly string[] }).marks ?? []).includes("label");
    const prev = out[out.length - 1];
    if (prev && prev.label === label) prev.text += text;
    else out.push({ text, label });
  }
  return out;
}

// ── The bridge to the prose surface ──────────────────────────────────────────────────────

/** A cell as the one-paragraph Section the prose editor edits. */
export function cellAsSection(cell: TableCell | undefined): SectionBlock {
  return {
    type: "section",
    headline: { type: "h2", inlines: [] },
    content: [{ type: "p", inlines: (cell?.inlines ?? []) as RichInline[] }],
    keep_narrow: false,
  };
}

/** Read a cell back: every paragraph's runs, in order, joined by a space where the author split
 *  one with Enter (a cell holds one run list). Anything that isn't a paragraph is ignored —
 *  the cell editor offers nothing else. */
export function sectionToCell(section: SectionBlock): TableCell {
  const inlines: RichInline[] = [];
  for (const n of section.content ?? []) {
    if (n.type !== "p") continue;
    if (inlines.length && (n.inlines ?? []).length) inlines.push({ type: "text", text: " " });
    inlines.push(...((n.inlines ?? []) as RichInline[]));
  }
  // The prose surface's runs are the paragraph's `Inline`; a cell's may also carry `label`
  // (BACKLOG-0376), which the same mark commands set, so the runs pass through unchanged.
  return { inlines: inlines.slice(0, MAX_CELL_RUNS) as CellRun[] };
}
