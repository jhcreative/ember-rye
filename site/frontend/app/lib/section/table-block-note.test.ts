// BACKLOG-0374 — a cell's note in the table editor's model: added, edited through the prose
// bridge, kept when the cell's own words are edited, removed, capped, and an incomplete note
// held back from the save like an unnamed column (PQ-21).

import { describe, expect, it } from "vitest";

import {
  MAX_CELL_NOTE_NODES,
  MAX_TABLE_NOTES,
  cellAsSection,
  countNotes,
  editCellWords,
  emptyCellNote,
  emptyTableBlock,
  isTableComplete,
  noteAsSection,
  sectionToCell,
  sectionToNote,
  setCellNote,
  setColumnLabel,
  type TableBlock,
} from "./table-block";
import { heldBackReason } from "./held-back";
import { savedBlockAtRisk } from "./held-back";

const named = (): TableBlock =>
  setColumnLabel(setColumnLabel({ ...emptyTableBlock(), caption: "Options" }, 0, "Option"), 1, "Watch for");

describe("a cell's note", () => {
  it("is born incomplete: no label, no title, one empty paragraph for the caret", () => {
    expect(emptyCellNote()).toEqual({ label: "", title: "", content: [{ type: "p", inlines: [] }] });
    const t = setCellNote(named(), 0, 1, emptyCellNote());
    expect(countNotes(t)).toBe(1);
    expect(isTableComplete(t)).toBe(false);
    expect(heldBackReason(t)).toBe("Not saved yet — give every side panel a label and a title.");
  });

  it("is complete once it has a label and a title", () => {
    const t = setCellNote(named(), 0, 1, { ...emptyCellNote(), label: "Details", title: "Fezolinetant" });
    expect(isTableComplete(t)).toBe(true);
    expect(heldBackReason(t)).toBeNull();
    expect(isTableComplete(setCellNote(t, 0, 1, { ...emptyCellNote(), label: " ", title: "x" }))).toBe(false);
  });

  it("a caption or a column still comes first in the reason", () => {
    const t = setCellNote(emptyTableBlock(), 0, 1, emptyCellNote());
    expect(heldBackReason(t)).toBe("Not saved yet — add a caption and name every column.");
  });

  it("a saved table given a blank note is held, never pruned", () => {
    const saved = [named()];
    const now = [setCellNote(named(), 0, 1, emptyCellNote())];
    expect(savedBlockAtRisk(now, saved)).toBe("Changes not saved — give every side panel a label and a title.");
  });

  it("editing the cell's own words keeps its note", () => {
    const note = { ...emptyCellNote(), label: "Details", title: "T" };
    let t = setCellNote(named(), 0, 1, note);
    const section = cellAsSection(t.rows![0].cells![1]);
    section.content = [{ type: "p", inlines: [{ type: "text", text: "Liver tests" }] }];
    t = editCellWords(t, 0, 1, sectionToCell(section));
    expect(t.rows![0].cells![1].inlines).toEqual([{ type: "text", text: "Liver tests" }]);
    expect(t.rows![0].cells![1].note).toEqual(note);
  });

  it("removing it leaves the cell as it was, with no note key", () => {
    const t = setCellNote(setCellNote(named(), 0, 1, emptyCellNote()), 0, 1, null);
    expect(countNotes(t)).toBe(0);
    expect("note" in t.rows![0].cells![1]).toBe(false);
  });

  it("the body round-trips the prose bridge, keeping only p / ul / ol, capped", () => {
    const note = { ...emptyCellNote(), label: "Details", title: "T" };
    const section = noteAsSection(note);
    expect(section.headline?.inlines).toEqual([]);
    section.content = [
      { type: "p", inlines: [{ type: "text", text: "One" }] },
      { type: "h3", inlines: [{ text: "A heading has no place in a note" }] },
      { type: "ul", items: [{ type: "li", inlines: [{ type: "text", text: "Two" }, { type: "cite", cite_id: "r1" }] }] },
      ...Array.from({ length: MAX_CELL_NOTE_NODES + 5 }, () => ({ type: "p" as const, inlines: [] })),
    ];
    const back = sectionToNote(note, section);
    expect(back.label).toBe("Details");
    expect((back.content ?? []).map((n) => n.type).slice(0, 2)).toEqual(["p", "ul"]);
    expect(back.content).toHaveLength(MAX_CELL_NOTE_NODES);
  });

  it("no more than MAX_TABLE_NOTES notes: a further one is refused", () => {
    let t = named();
    for (let i = 0; i < MAX_TABLE_NOTES + 2; i++) t = { ...t, rows: [...(t.rows ?? []), { cells: [{ inlines: [] }, { inlines: [] }] }] };
    for (let r = 0; r < MAX_TABLE_NOTES + 2; r++) t = setCellNote(t, r, 1, emptyCellNote());
    expect(countNotes(t)).toBe(MAX_TABLE_NOTES);
  });
});
