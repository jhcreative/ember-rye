// BACKLOG-0340 (b/d) — the content table's editor model. Every op keeps the grid rectangular
// (the backend 422s a ragged row), and the cell bridge to the prose surface round-trips marks,
// links and cite atoms.

import { describe, expect, it } from "vitest";

import {
  MAX_TABLE_COLUMNS,
  addColumn,
  addRow,
  cellAsSection,
  cellText,
  emptyTableBlock,
  isTableComplete,
  moveRow,
  removeColumn,
  removeRow,
  sectionToCell,
  setCell,
  setColumnLabel,
  type TableBlock,
} from "./table-block";
import { dropIncompleteOuterBlocks, heldBackReason } from "./section-model";

const widths = (t: TableBlock) => (t.rows ?? []).map((r) => (r.cells ?? []).length);

describe("table editor model — always rectangular", () => {
  it("is born 2 × 2, empty, and incomplete", () => {
    const t = emptyTableBlock();
    expect(t.columns).toEqual(["", ""]);
    expect(widths(t)).toEqual([2, 2]);
    expect(isTableComplete(t)).toBe(false);
  });

  it("adding / removing a column adds / removes a cell in every row", () => {
    let t = addColumn(emptyTableBlock());
    expect(t.columns).toHaveLength(3);
    expect(widths(t)).toEqual([3, 3]);
    t = removeColumn(t, 0);
    expect(widths(t)).toEqual([2, 2]);
  });

  it("never drops below one column, never past the cap", () => {
    let t = removeColumn(removeColumn(emptyTableBlock(), 0), 0);
    expect(t.columns).toHaveLength(1);
    for (let i = 0; i < 20; i++) t = addColumn(t);
    expect(t.columns).toHaveLength(MAX_TABLE_COLUMNS);
  });

  it("rows add at the column width, move by swap, remove", () => {
    let t = addRow(addColumn(emptyTableBlock()));
    expect(widths(t)).toEqual([3, 3, 3]);
    t = setCell(t, 0, 0, { inlines: [{ type: "text", text: "first" }] });
    t = moveRow(t, 0, "down");
    expect(cellText(t.rows![1].cells![0])).toBe("first");
    t = removeRow(t, 1);
    expect(t.rows).toHaveLength(2);
    expect(t.rows!.some((r) => cellText(r.cells![0]) === "first")).toBe(false);
  });

  it("is complete once captioned and every column is named", () => {
    let t = { ...emptyTableBlock(), caption: "Options" };
    expect(isTableComplete(t)).toBe(false);
    t = setColumnLabel(setColumnLabel(t, 0, "Option"), 1, "Evidence");
    expect(isTableComplete(t)).toBe(true);
  });
});

describe("table — the save boundary holds an incomplete table back (PQ-21)", () => {
  it("names why, and prunes it from the PUT until it is complete", () => {
    const t = emptyTableBlock();
    expect(heldBackReason(t)).toMatch(/caption/i);
    expect(dropIncompleteOuterBlocks([t])).toEqual([]);
    const done = setColumnLabel(setColumnLabel({ ...t, caption: "Options" }, 0, "A"), 1, "B");
    expect(heldBackReason(done)).toBeNull();
    expect(dropIncompleteOuterBlocks([done])).toEqual([done]);
  });
});

describe("table — the cell ↔ prose-surface bridge", () => {
  const rich = [
    { type: "text" as const, text: "Strong", marks: ["strong" as const], href: "/guide" },
    { type: "cite" as const, cite_id: "ref-1" },
  ];

  it("round-trips marks, links and a cite atom", () => {
    expect(sectionToCell(cellAsSection({ inlines: rich }))).toEqual({ inlines: rich });
  });

  it("folds paragraphs split with Enter back into one run list", () => {
    const s = cellAsSection({ inlines: [{ type: "text", text: "a" }] });
    s.content = [...s.content!, { type: "p", inlines: [{ type: "text", text: "b" }] }];
    expect(sectionToCell(s).inlines).toEqual([
      { type: "text", text: "a" },
      { type: "text", text: " " },
      { type: "text", text: "b" },
    ]);
  });

  it("previews a cite as a marker placeholder", () => {
    expect(cellText({ inlines: rich })).toBe("Strong[·]");
  });
});

describe("table — the editor mirrors the backend's per-cell run cap (0340 review)", () => {
  it("a cell never carries more than MAX_CELL_RUNS runs, so a save never 422s on it", async () => {
    const { MAX_CELL_RUNS } = await import("./table-block");
    expect(MAX_CELL_RUNS).toBe(200);
    const s = cellAsSection({ inlines: Array.from({ length: 205 }, (_, i) => ({ type: "text" as const, text: `r${i}` })) });
    expect(sectionToCell(s).inlines).toHaveLength(MAX_CELL_RUNS);
  });
});
