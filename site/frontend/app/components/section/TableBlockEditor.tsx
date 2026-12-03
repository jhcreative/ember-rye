import { useEffect, useId, useRef, useState } from "react";
import { Button, Checkbox, DeleteButton, NavButton, TextInput } from "../primitives";
import { SectionEditor } from "./SectionEditor";
import {
  MAX_CELL_NOTE_LABEL_LEN,
  MAX_CELL_NOTE_TITLE_LEN,
  MAX_TABLE_COLUMNS,
  MAX_TABLE_NOTES,
  MAX_TABLE_ROWS,
  NOTE_OFFERS,
  type TableBlock,
  addColumn,
  addRow,
  cellAsSection,
  cellPreview,
  cellText,
  countNotes,
  editCellWords,
  emptyCellNote,
  moveRow,
  noteAsSection,
  removeColumn,
  removeRow,
  sectionToCell,
  sectionToNote,
  setCellNote,
  setColumnLabel,
} from "../../lib/section/table-block";

// TableBlockEditor (BACKLOG-0340) — the content table as an authoring grid.
//
// - The caption and the row-header switch lead; + Row and + Column sit on that row (PQ-28),
//   disabled at the backend's caps.
// - Column labels are plain inputs in the header row, each with the one delete primitive
//   (PQ-24). Every op keeps the grid rectangular (lib/section/table-block.ts).
// - A body cell reads as its text. Clicking it opens THAT cell in the Section's prose surface
//   (variant="prose", no foot offers), bridged by cellAsSection / sectionToCell, so a cell gets
//   Bold · Italic · Link · Cite from the same selection bubble a paragraph has — no second
//   rich-text editor — plus Label, the cell-only mark (BACKLOG-0376). One cell is open at a time.
// - Compact (BACKLOG-0376) is the table's density: a step smaller, for a dense reference table.
// - A SIDE PANEL (BACKLOG-0374): the open cell's long words can leave the cell. Under the grid,
//   for the open cell only, "+ Side panel" adds a note: a button label, a panel title and a body
//   edited in the same prose surface as a callout (+ Paragraph, + List). Under the grid, not in
//   the cell: a cell is ~260px wide and a panel's body is prose. The grid flags a cell that has one.
// - Row controls: Move up, Move down, Remove — the rail vocabulary every list uses.
// - The grid is an authoring MATRIX: on a phone it scrolls sideways inside its own box
//   (PQ-15) and is declared a 0268 exception, like the crawl matrix. The PUBLISHED table
//   stacks; the editor's grid keeps rows and columns visible because that is what is edited.
export function TableBlockEditor({
  block,
  onChange,
  citations = [],
}: {
  block: TableBlock;
  onChange: (block: TableBlock) => void;
  citations?: { cid: string; title: string }[];
}) {
  const [open, setOpen] = useState<{ r: number; c: number } | null>(null);
  const columns = block.columns ?? [];
  const rows = block.rows ?? [];
  const rowHeadId = useId();
  const densityId = useId();
  const openRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLTableElement>(null);
  // KEYBOARD PARITY (PQ-10): opening a cell moves the caret into it, so Enter on a cell is all a
  // keyboard author needs; Escape closes it and returns focus to that cell's button.
  useEffect(() => {
    if (!open) return;
    openRef.current?.querySelector<HTMLElement>('[contenteditable="true"]')?.focus();
    // Escape is heard at the document while a cell is open, not only inside it: the prose
    // surface re-renders on every keystroke and restores its caret a frame later, so a fast
    // Escape can land while focus is momentarily on <body> (found by the PP-14 run).
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Something inside already used this Escape (the selection bubble closing, a link field
      // cancelling): it was theirs, so the cell stays open.
      if (e.defaultPrevented) return;
      const active = document.activeElement;
      if (active && active !== document.body && !openRef.current?.contains(active)) return;
      e.preventDefault();
      closeCell(open.r, open.c);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);
  function closeCell(r: number, c: number) {
    setOpen(null);
    requestAnimationFrame(() => {
      // The hand-back is a frame late, so it only takes focus nobody holds: the closed cell's
      // editor unmounted, which leaves it on <body>. If focus moved inside that frame (Escape,
      // then Enter on the next cell, or Tab to "+ Row", at keyboard speed — the v1.0.3 gate),
      // the author put it there, and pulling it back left a new cell deaf to its own Escape or
      // turned the Enter meant for "+ Row" into re-opening this cell.
      const held = document.activeElement;
      if (held && held !== document.body) return;
      gridRef.current?.querySelector<HTMLElement>(`[data-cell="${r}-${c}"]`)?.focus();
    });
  }

  return (
    <div className="tlr-table-editor">
      <div className="tlr-table-editor-head">
        <TextInput
          label="Table Caption"
          required
          value={block.caption ?? ""}
          onChange={(next) => onChange({ ...block, caption: next })}
          placeholder="Options at a glance"
          maxLength={300}
        />
        <Checkbox
          id={rowHeadId}
          label="First column names each row"
          value={Boolean(block.row_headers)}
          onChange={(next) => onChange({ ...block, row_headers: next })}
        />
        {/* BACKLOG-0376 — a dense reference table (5+ columns, 15+ rows) sets a step smaller,
            with a row hover on desktop. Per table: a three-row table reads better at default. */}
        <Checkbox
          id={densityId}
          label="Compact"
          value={block.density === "compact"}
          onChange={(next) => onChange({ ...block, density: next ? "compact" : "default" })}
        />
        <div className="tlr-table-editor-adds">
          <Button
            variant="text"
            disabled={rows.length >= MAX_TABLE_ROWS}
            onClick={() => onChange(addRow(block))}
          >
            + Row
          </Button>
          <Button
            variant="text"
            disabled={columns.length >= MAX_TABLE_COLUMNS}
            onClick={() => onChange(addColumn(block))}
          >
            + Column
          </Button>
        </div>
      </div>
      <div className="tlr-table-editor-scroll" data-tlr-table-exception="matrix">
        <table className="tlr-table-editor-grid" ref={gridRef}>
          <thead>
            <tr>
              {columns.map((label, c) => (
                <th key={c} scope="col">
                  <div className="tlr-table-editor-colhead">
                    <TextInput
                      label={`Column ${c + 1} label`}
                      hideLabel
                      required
                      value={label}
                      onChange={(next) => onChange(setColumnLabel(block, c, next))}
                      placeholder={`Column ${c + 1}`}
                      maxLength={80}
                    />
                    <DeleteButton
                      label={`Remove column ${label || c + 1}`}
                      disabled={columns.length <= 1}
                      onClick={() => {
                        setOpen(null);
                        onChange(removeColumn(block, c));
                      }}
                    />
                  </div>
                </th>
              ))}
              <th scope="col">
                <span className="tlr-visually-hidden">Row controls</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, r) => (
              <tr key={r}>
                {columns.map((label, c) => {
                  const isOpen = open?.r === r && open?.c === c;
                  const cell = row.cells?.[c];
                  const Tag = block.row_headers && c === 0 ? "th" : "td";
                  return (
                    <Tag key={c} scope={Tag === "th" ? "row" : undefined} data-open={isOpen || undefined}>
                      {isOpen ? (
                        <div ref={openRef}>
                          <SectionEditor
                            variant="prose"
                            offers={[]}
                            cellMarks
                            block={cellAsSection(cell)}
                            // editCellWords, not setCell: the cell's note (0374) survives an edit of its words.
                            onChange={(next) => onChange(editCellWords(block, r, c, sectionToCell(next)))}
                            band="desktop"
                            citations={citations}
                          />
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="tlr-table-editor-cell"
                          data-cell={`${r}-${c}`}
                          aria-label={`Edit row ${r + 1}, ${label || `column ${c + 1}`}`}
                          onClick={() => setOpen({ r, c })}
                        >
                          {cellText(cell) ? (
                            cellPreview(cell).map((part, i) =>
                              part.label ? (
                                <span key={i} className="tlr-cell-label">
                                  {part.text}
                                </span>
                              ) : (
                                part.text
                              ),
                            )
                          ) : (
                            <span className="tlr-table-editor-empty">—</span>
                          )}
                          {cell?.note ? (
                            <span className="tlr-table-editor-note-flag">
                              {cell.note.label.trim() || "Side panel"}
                            </span>
                          ) : null}
                        </button>
                      )}
                    </Tag>
                  );
                })}
                <td className="tlr-table-editor-rowctl">
                  <div role="group" aria-label={`Row ${r + 1} controls`}>
                    <NavButton
                      direction="up"
                      label={`Move row ${r + 1} up`}
                      variant="muted"
                      disabled={r === 0}
                      onClick={() => {
                        setOpen(null);
                        onChange(moveRow(block, r, "up"));
                      }}
                    />
                    <NavButton
                      direction="down"
                      label={`Move row ${r + 1} down`}
                      variant="muted"
                      disabled={r === rows.length - 1}
                      onClick={() => {
                        setOpen(null);
                        onChange(moveRow(block, r, "down"));
                      }}
                    />
                    <DeleteButton
                      label={`Remove row ${r + 1}`}
                      onClick={() => {
                        setOpen(null);
                        onChange(removeRow(block, r));
                      }}
                    />
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {open ? renderNoteEditor(open.r, open.c) : null}
    </div>
  );

  // The open cell's side panel (BACKLOG-0374): offered, or edited, under the grid.
  function renderNoteEditor(r: number, c: number) {
    const note = rows[r]?.cells?.[c]?.note;
    const where = `row ${r + 1}, ${columns[c] || `column ${c + 1}`}`;
    if (!note) {
      return (
        <div className="tlr-table-editor-note" role="group" aria-label={`Side panel, ${where}`}>
          <Button
            variant="text"
            disabled={countNotes(block) >= MAX_TABLE_NOTES}
            onClick={() => onChange(setCellNote(block, r, c, emptyCellNote()))}
          >
            + Side panel
          </Button>
        </div>
      );
    }
    return (
      <div className="tlr-table-editor-note" role="group" aria-label={`Side panel, ${where}`}>
        <div className="tlr-table-editor-note-head">
          <TextInput
            label="Button label"
            required
            value={note.label}
            onChange={(next) => onChange(setCellNote(block, r, c, { ...note, label: next }))}
            placeholder="Details"
            maxLength={MAX_CELL_NOTE_LABEL_LEN}
          />
          <TextInput
            label="Panel title"
            required
            value={note.title}
            onChange={(next) => onChange(setCellNote(block, r, c, { ...note, title: next }))}
            placeholder="What the panel is about"
            maxLength={MAX_CELL_NOTE_TITLE_LEN}
          />
          <DeleteButton
            label={`Remove the side panel, ${where}`}
            onClick={() => onChange(setCellNote(block, r, c, null))}
          />
        </div>
        <div className="tlr-table-editor-note-body" role="group" aria-label="Side panel body">
          <SectionEditor
            variant="prose"
            offers={NOTE_OFFERS}
            block={noteAsSection(note)}
            onChange={(next) => onChange(setCellNote(block, r, c, sectionToNote(note, next)))}
            band="desktop"
            citations={citations}
          />
        </div>
      </div>
    );
  }
}
