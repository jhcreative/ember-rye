// BACKLOG-0340 review (required #1, PQ-21/PQ-5) — a block that was ALREADY SAVED and is then made
// incomplete (a column label or caption retyped from blank) must never be pruned from the PUT:
// pruning it tells the server to delete it, with every row and cite. Only a never-saved block may
// be held back. `savedBlockAtRisk` is the guard the save path asks before it sends.

import { describe, expect, it } from "vitest";

import { savedBlockAtRisk } from "./held-back";
import { emptyTableBlock, setColumnLabel, type TableBlock } from "./table-block";
import { emptyCalloutBlock } from "./callout-block";

const complete = (caption = "Options"): TableBlock =>
  setColumnLabel(setColumnLabel({ ...emptyTableBlock(), caption }, 0, "Option"), 1, "Evidence");

describe("savedBlockAtRisk — never prune a block the last save persisted", () => {
  it("a saved table whose header is blanked is at risk, with an honest reason", () => {
    const saved = [complete()];
    const now = [setColumnLabel(complete(), 1, "")];
    expect(savedBlockAtRisk(now, saved)).toBe("Changes not saved — add a caption and name every column.");
  });

  it("a saved table whose caption is blanked (whitespace) is at risk", () => {
    expect(savedBlockAtRisk([complete("   ")], [complete()])).toMatch(/^Changes not saved/);
  });

  it("a saved callout whose title is cleared is at risk", () => {
    const saved = [{ ...emptyCalloutBlock(), title: "Steps" }];
    expect(savedBlockAtRisk([emptyCalloutBlock()], saved)).toBe("Changes not saved — add a title.");
  });

  it("a NEVER-saved incomplete block is not at risk (it is simply held back)", () => {
    expect(savedBlockAtRisk([complete(), emptyTableBlock()], [complete()])).toBeNull();
    expect(savedBlockAtRisk([emptyTableBlock()], [])).toBeNull();
    // The last save SENT the incomplete block too (the baseline is what was sent); it was
    // pruned server-side, so it was never persisted and is still not at risk.
    expect(savedBlockAtRisk([emptyTableBlock()], [emptyTableBlock()])).toBeNull();
  });

  it("complete blocks and deletions are never at risk", () => {
    expect(savedBlockAtRisk([complete()], [complete()])).toBeNull();
    expect(savedBlockAtRisk([], [complete()])).toBeNull(); // deleting a table is the author's call
  });

  it("counts per type: one saved table edited blank beside a complete one is at risk", () => {
    const saved = [complete("A"), complete("B")];
    expect(savedBlockAtRisk([complete("A"), complete("")], saved)).toMatch(/^Changes not saved/);
  });
});
