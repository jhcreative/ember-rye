import { describe, expect, it } from "vitest";

import { emptySmallprintBlock, sectionToSmallprint, smallprintAsSection } from "./smallprint";
import { dropIncompleteOuterBlocks, heldBackReason } from "./held-back";
import { emptyLeafBlock, offeredChoices } from "./block-choices";

// BACKLOG-0414 — the Workbench side of the small print: offered after Blockquote, held back
// until it says something (PQ-21), and edited on the paragraph's surface without losing a run,
// a link, a cite or the tool's marker.

const text = (t: string, over: Record<string, unknown> = {}) => ({ type: "text" as const, text: t, ...over });

describe("small print — the add panel", () => {
  it("is offered right after Blockquote, and one click inserts an empty one", () => {
    const types = offeredChoices.map((c) => c.type);
    expect(types.indexOf("smallprint")).toBe(types.indexOf("blockquote") + 1);
    expect(emptyLeafBlock("smallprint")).toEqual({ type: "smallprint", inlines: [], marker: null });
  });
});

describe("small print — the save boundary (PQ-21)", () => {
  it("held back until it carries visible text; then saved as is", () => {
    expect(heldBackReason(emptySmallprintBlock())).toBe("Not saved yet — add the fine print.");
    const blank = { ...emptySmallprintBlock(), inlines: [text("   ")] };
    expect(heldBackReason(blank)).toBe("Not saved yet — add the fine print.");
    const done = { ...emptySmallprintBlock(), inlines: [text("Not advice.")] };
    expect(heldBackReason(done)).toBeNull();
    expect(dropIncompleteOuterBlocks([emptySmallprintBlock(), done])).toEqual([done]);
  });
});

describe("small print — the prose bridge", () => {
  it("round-trips runs, marks, links, cites and the marker", () => {
    const block = {
      type: "smallprint" as const,
      inlines: [text("Not advice. ", { marks: ["em"] }), text("Terms", { href: "/terms" }), { type: "cite" as const, cite_id: "ref-1" }],
      marker: "podcast-disclaimer",
    };
    expect(sectionToSmallprint(block, smallprintAsSection(block))).toEqual({
      ...block,
      inlines: [text("Not advice. ", { marks: ["em"] }), text("Terms", { href: "/terms" }), { type: "cite", cite_id: "ref-1" }],
    });
  });

  it("an Enter that split it folds back into one paragraph; empty runs drop", () => {
    const block = emptySmallprintBlock();
    const section = smallprintAsSection(block);
    section.content = [
      { type: "p", inlines: [text("First.")] },
      { type: "p", inlines: [text("Second."), text("")] },
    ];
    expect(sectionToSmallprint(block, section).inlines.map((r) => (r.type === "cite" ? "" : r.text))).toEqual([
      "First.",
      " ",
      "Second.",
    ]);
  });
});
