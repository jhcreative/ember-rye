import { describe, expect, it } from "vitest";

import {
  type StackBlock,
  insertBlock,
  moveBlock,
  newSectionBlock,
  pinnedInsertIndex,
  removeBlock,
  replaceBlock,
} from "./block-stack";

// AC-9 — the outer block-stack arrange gesture. These prove the pure ops the shared
// "arranging" altitude is built on (move/add/remove/replace) behave identically for
// EVERY block type (the gesture is type-agnostic — BLOCKS-04/05 reuse it unchanged)
// and respect the same end-stop boundaries the reorder buttons disable on.

const a: StackBlock = { type: "section" };
const b: StackBlock = { type: "image" };
const c: StackBlock = { type: "code" };

describe("AC-9 — moveBlock (the pages-table reorder vocabulary on the stack)", () => {
  it("moves a block up / down by one slot", () => {
    expect(moveBlock([a, b, c], 1, "up")).toEqual([b, a, c]);
    expect(moveBlock([a, b, c], 1, "down")).toEqual([a, c, b]);
  });
  it("no-ops at the end stops (first can't go up, last can't go down)", () => {
    expect(moveBlock([a, b, c], 0, "up")).toEqual([a, b, c]);
    expect(moveBlock([a, b, c], 2, "down")).toEqual([a, b, c]);
  });
  it("works for any block type (type-agnostic gesture)", () => {
    // An image and a code block reorder exactly like a section — the stack never
    // inspects block internals (shared infra for BLOCKS-04/05).
    expect(moveBlock([b, c], 0, "down")).toEqual([c, b]);
  });
  it("does not mutate the input array", () => {
    const input = [a, b, c];
    moveBlock(input, 0, "down");
    expect(input).toEqual([a, b, c]);
  });
});

describe("AC-9 — insertBlock (the inline +)", () => {
  it("inserts at a middle slot, both ends, and clamps out-of-range", () => {
    expect(insertBlock([a, c], 1, b)).toEqual([a, b, c]);
    expect(insertBlock([a], 0, b)).toEqual([b, a]);
    expect(insertBlock([a], 5, b)).toEqual([a, b]); // clamped to end
  });
  it("newSectionBlock is an empty Section (headline slot occupied-but-empty, no content)", () => {
    // ADR-0024 C-pivot: a fresh Section is born with its REQUIRED headline (h2) slot
    // present-but-empty and an empty `content` list — never a flat `nodes[]`.
    const s = newSectionBlock();
    expect(s.type).toBe("section");
    expect(s).toEqual({
      type: "section",
      headline: { type: "h2", inlines: [] },
      content: [],
      keep_narrow: false,
    });
  });
});

describe("AC-9 — removeBlock (the quiet remove)", () => {
  it("removes a block at an index; out-of-range no-ops", () => {
    expect(removeBlock([a, b, c], 1)).toEqual([a, c]);
    expect(removeBlock([a, b, c], 9)).toEqual([a, b, c]);
  });
});

describe("AC-9 — replaceBlock (a Section edit re-commits its tree)", () => {
  it("swaps the block at an index, leaving the rest", () => {
    const edited: StackBlock = { type: "section" };
    expect(replaceBlock([a, b, c], 1, edited)).toEqual([a, edited, c]);
  });
});

describe("BLOCKS-13 AC-04 — pinnedInsertIndex (citations block pinned last)", () => {
  const cite: StackBlock = { type: "citations" };

  it("a NEW citations block always targets the end, ignoring the panel's own slot", () => {
    expect(pinnedInsertIndex([a, b, c], 0, "citations")).toBe(3);
    expect(pinnedInsertIndex([a, b, c], 1, "citations")).toBe(3);
    expect(pinnedInsertIndex([], 0, "citations")).toBe(0);
  });

  it("no existing citations block: any other insert is unaffected (passthrough)", () => {
    expect(pinnedInsertIndex([a, b, c], 1, "section")).toBe(1);
    expect(pinnedInsertIndex([a, b, c], 3, "image")).toBe(3);
  });

  it("an existing citations block caps every OTHER insert at its index", () => {
    const blocks = [a, b, cite]; // citations at index 2 (last)
    expect(pinnedInsertIndex(blocks, 3, "section")).toBe(2); // "after" clamps to its slot
    expect(pinnedInsertIndex(blocks, 1, "image")).toBe(1); // before it: unaffected
    expect(pinnedInsertIndex(blocks, 2, "code")).toBe(2); // exactly at it: unaffected (still before)
  });

  // BACKLOG-0446 AC-1: the cap holds only while the citations block IS last. The RSB home page
  // (2026-10-21) carries "Sources" at 5 of 11, under the reviews it cites; every `+` from slot 6
  // to 11 landed at 5, three to six blocks above the click, silently.
  it("a MID-PAGE citations block never moves an insert (the RSB home page shape)", () => {
    const home = [a, a, a, b, a, cite, a, b, a, a, c]; // Sources at 5 of 11
    expect(pinnedInsertIndex(home, 8, "video_gallery")).toBe(8);
    expect(pinnedInsertIndex(home, 6, "section")).toBe(6);
    expect(pinnedInsertIndex(home, 11, "image")).toBe(11);
    expect(pinnedInsertIndex(home, 2, "section")).toBe(2);
  });

  it("a LAST citations block still keeps an insert below it above it", () => {
    expect(pinnedInsertIndex([a, b, cite], 3, "video_gallery")).toBe(2);
  });

  it("inserting a second citations block still targets the end, past the first", () => {
    const blocks = [a, cite];
    expect(pinnedInsertIndex(blocks, 0, "citations")).toBe(2);
  });
});
