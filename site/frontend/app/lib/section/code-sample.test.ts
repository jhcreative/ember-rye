import { describe, expect, it } from "vitest";

import { codeSampleHeldBackReason, emptyCodeSampleBlock } from "./code-sample";
import { dropIncompleteOuterBlocks, heldBackReason } from "./held-back";
import { emptyLeafBlock, offeredChoices } from "./block-choices";

// BACKLOG-0417 — the Workbench side of the code sample: the + Panel offers it, the empty block
// is held out of the save until it carries code (PQ-21), and a held-back block says why.

describe("code sample — the add panel (AC-4)", () => {
  it("is offered, right after Code: run it, or show it", () => {
    const types = offeredChoices.map((c) => c.type);
    expect(types.indexOf("code_sample")).toBe(types.indexOf("code") + 1);
    expect(offeredChoices.find((c) => c.type === "code_sample")?.label).toBe("Code sample");
  });

  it("one click inserts an empty sample", () => {
    expect(emptyLeafBlock("code_sample")).toEqual(emptyCodeSampleBlock());
    expect(emptyCodeSampleBlock()).toEqual({ type: "code_sample", code: "", language: null, caption: null });
  });
});

describe("code sample — the save boundary (PQ-21)", () => {
  it("an empty or blank sample is held back, with the reason", () => {
    expect(heldBackReason(emptyCodeSampleBlock())).toBe("Not saved yet — add the code.");
    const blank = { ...emptyCodeSampleBlock(), code: " \n\t" };
    expect(heldBackReason(blank)).toBe("Not saved yet — add the code.");
  });

  it("a NUL holds it back rather than 422-ing the whole page", () => {
    expect(codeSampleHeldBackReason({ ...emptyCodeSampleBlock(), code: "a\u0000b" })).toMatch(/NUL/);
  });

  it("code — whitespace and all — saves, and the payload keeps it verbatim", () => {
    const sample = { ...emptyCodeSampleBlock(), code: "\n  x = 1\n" };
    expect(heldBackReason(sample)).toBeNull();
    const out = dropIncompleteOuterBlocks([emptyCodeSampleBlock(), sample]);
    expect(out).toEqual([sample]);
  });
});
