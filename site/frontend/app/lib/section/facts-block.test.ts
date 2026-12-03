import { describe, expect, it } from "vitest";

import {
  addRow,
  addValue,
  emptyFactsBlock,
  factsHeldBackReason,
  moveRow,
  removeRow,
  removeValue,
  updateRow,
  valueHrefError,
  type FactsBlock,
} from "./facts-block";
import { heldBackReason } from "./held-back";
import { emptyLeafBlock } from "./block-choices";

const filled: FactsBlock = {
  type: "facts",
  rows: [
    { label: "Metals", values: [{ text: "Gold", href: "/tags/gold" }] },
    { label: "Stones", values: [{ text: "Sapphire" }] },
  ],
};

describe("facts block model (BACKLOG-0506)", () => {
  it("is born with one empty row, and the leaf factory makes it", () => {
    expect(emptyFactsBlock()).toEqual({
      type: "facts",
      rows: [{ label: "", values: [{ text: "" }] }],
    });
    expect(emptyLeafBlock("facts")).toEqual(emptyFactsBlock());
  });

  it("adds, reorders and removes rows", () => {
    expect(addRow(filled).rows).toHaveLength(3);
    expect(moveRow(filled, 1, "up").rows!.map((r) => r.label)).toEqual([
      "Stones",
      "Metals",
    ]);
    expect(moveRow(filled, 0, "up")).toBe(filled);
    expect(removeRow(filled, 0).rows!.map((r) => r.label)).toEqual(["Stones"]);
  });

  it("adds and removes values, keeping at least one", () => {
    const row = filled.rows![1];
    expect(addValue(row).values).toHaveLength(2);
    expect(removeValue(row, 0)).toBe(row);
    expect(removeValue(addValue(row), 1).values).toEqual([
      { text: "Sapphire" },
    ]);
  });

  it("checks a link with the shared href rule; blank is no link", () => {
    expect(valueHrefError({ text: "x", href: "" })).toBeUndefined();
    expect(valueHrefError({ text: "x", href: "/tags/gold" })).toBeUndefined();
    expect(valueHrefError({ text: "x", href: "javascript:alert(1)" })).toMatch(
      /https:\/\//,
    );
  });

  it("holds back an unfinished block, through the shared held-back gate", () => {
    expect(heldBackReason(filled)).toBeNull();
    expect(heldBackReason(emptyFactsBlock())).toMatch(/label/);
    const badLink = updateRow(filled, 0, {
      label: "Metals",
      values: [{ text: "Gold", href: "http://x" }],
    });
    expect(factsHeldBackReason(badLink)).toMatch(/link/);
    expect(factsHeldBackReason({ type: "facts", rows: [] })).toBeNull();
  });

  it("speaks without dashes (PQ-34)", () => {
    expect(factsHeldBackReason(emptyFactsBlock())).not.toMatch(/[–—]/);
  });
});
