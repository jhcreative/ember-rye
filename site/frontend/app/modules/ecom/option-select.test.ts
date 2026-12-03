import { describe, expect, it } from "vitest";

import { edgeEnabled, nextEnabled, typeAhead, type OptionState } from "./option-select";

const o = (label: string, disabled = false): OptionState => ({ value: label, label, disabled });
const METALS = [o("sterling silver"), o("gold vermeil")];
const SIZES = [o("Small", true), o("Medium"), o("Large"), o("XL", true)];

describe("the Select primitive's public twin — keyboard model (PQ-6, same as Select.tsx)", () => {
  it("arrows move between ENABLED options and wrap", () => {
    expect(nextEnabled(METALS, 0, 1)).toBe(1);
    expect(nextEnabled(METALS, 1, 1)).toBe(0); // wraps
    expect(nextEnabled(METALS, 0, -1)).toBe(1);
  });

  it("skips a disabled (unavailable) option in either direction", () => {
    expect(nextEnabled(SIZES, 1, 1)).toBe(2);
    expect(nextEnabled(SIZES, 2, 1)).toBe(1); // XL is disabled, Small is disabled → back to Medium
    expect(nextEnabled(SIZES, 1, -1)).toBe(2); // Small disabled → wraps past XL (disabled) to Large
  });

  it("Home and End land on the first / last ENABLED option", () => {
    expect(edgeEnabled(SIZES, "first")).toBe(1);
    expect(edgeEnabled(SIZES, "last")).toBe(2);
    expect(edgeEnabled([o("a", true)], "first")).toBe(-1);
  });

  it("type-ahead jumps to the next option starting with the letter, and advances on repeat", () => {
    expect(typeAhead(METALS, -1, "g")).toBe(1);
    expect(typeAhead(METALS, 1, "s")).toBe(0);
    expect(typeAhead(SIZES, -1, "s")).toBe(-1); // Small is disabled — never reachable
    expect(typeAhead(SIZES, 1, "L")).toBe(2); // case-insensitive
  });

  it("with nothing enabled there is nowhere to go", () => {
    expect(nextEnabled([o("a", true), o("b", true)], 0, 1)).toBe(-1);
    expect(nextEnabled([], 0, 1)).toBe(-1);
  });
});
