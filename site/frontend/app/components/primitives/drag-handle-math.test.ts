import { describe, expect, it } from "vitest";

import { clampValue, nextValueForKey, type KeyResizeOptions } from "./drag-handle-math";

describe("clampValue", () => {
  it("returns the value when inside the range", () => {
    expect(clampValue(300, 220, 650)).toBe(300);
  });
  it("clamps below min up to min", () => {
    expect(clampValue(100, 220, 650)).toBe(220);
  });
  it("clamps above max down to max", () => {
    expect(clampValue(900, 220, 650)).toBe(650);
  });
  it("never returns below min when the range is inverted (max < min)", () => {
    // A degenerate container measured smaller than min must still yield min,
    // not a value above the undersized max.
    expect(clampValue(500, 220, 100)).toBe(220);
    expect(clampValue(50, 220, 100)).toBe(220);
  });
});

const base: Omit<KeyResizeOptions, "shiftKey"> = {
  value: 300,
  min: 220,
  max: 650,
  step: 10,
  shiftStep: 50,
  homeValue: 220,
  endValue: 1280,
};

describe("nextValueForKey", () => {
  it("ArrowRight grows by step", () => {
    expect(nextValueForKey("ArrowRight", { ...base, shiftKey: false })).toBe(310);
  });
  it("ArrowLeft shrinks by step", () => {
    expect(nextValueForKey("ArrowLeft", { ...base, shiftKey: false })).toBe(290);
  });
  it("shift uses the larger step", () => {
    expect(nextValueForKey("ArrowRight", { ...base, shiftKey: true })).toBe(350);
    expect(nextValueForKey("ArrowLeft", { ...base, shiftKey: true })).toBe(250);
  });
  it("clamps the stepped result to the range", () => {
    expect(nextValueForKey("ArrowLeft", { ...base, value: 225, shiftKey: true })).toBe(220);
    expect(nextValueForKey("ArrowRight", { ...base, value: 640, max: 650, shiftKey: true })).toBe(650);
  });
  it("Home jumps to homeValue (clamped)", () => {
    expect(nextValueForKey("Home", { ...base, shiftKey: false })).toBe(220);
  });
  it("End jumps to endValue, clamped to max", () => {
    // endValue 1280 exceeds max 650 → clamps to max.
    expect(nextValueForKey("End", { ...base, shiftKey: false })).toBe(650);
    // when max admits it, End reaches endValue exactly.
    expect(nextValueForKey("End", { ...base, max: 2000, shiftKey: false })).toBe(1280);
  });
  it("returns null for any non-handle key (host no-ops)", () => {
    expect(nextValueForKey("ArrowUp", { ...base, shiftKey: false })).toBeNull();
    expect(nextValueForKey("a", { ...base, shiftKey: false })).toBeNull();
    expect(nextValueForKey("Enter", { ...base, shiftKey: false })).toBeNull();
  });
});
