import { describe, expect, it } from "vitest";

import {
  CODE_BOX_CAP,
  CODE_BOX_EMPTY,
  CODE_LINE_HEIGHT,
  CODE_MIN_LINES,
  codeBoxFloor,
  codeBoxHeight,
} from "./code-height";

const lines = (n: number) => n * CODE_LINE_HEIGHT;
// A column header plus borders, about what the three-column layout measures.
const CHROME = 29;

describe("code box height (BACKLOG-0437)", () => {
  it("AC-1: the empty box is 40% of 420px, 168px", () => {
    expect(CODE_BOX_EMPTY).toBe(168);
    expect(codeBoxHeight([lines(1), lines(1), lines(1)], CHROME)).toBe(168);
    expect(codeBoxHeight([], CHROME)).toBe(168);
  });

  it("AC-1: the empty box shows at least five lines; when 168px cannot, five lines wins", () => {
    expect(codeBoxFloor(CHROME) - CHROME).toBeGreaterThanOrEqual(lines(CODE_MIN_LINES));
    // A tall language strip (the narrow layout) that would leave fewer than five lines.
    const tallChrome = 80;
    expect(codeBoxFloor(tallChrome)).toBe(tallChrome + lines(CODE_MIN_LINES));
    expect(codeBoxHeight([lines(1)], tallChrome)).toBe(tallChrome + lines(5));
  });

  it("AC-2: grows to the TALLEST column plus its chrome", () => {
    expect(codeBoxHeight([lines(2), lines(9), lines(4)], CHROME)).toBe(CHROME + lines(9));
  });

  it("AC-2: stops at 420px, past which each column scrolls inside", () => {
    expect(codeBoxHeight([lines(40)], CHROME)).toBe(CODE_BOX_CAP);
    expect(codeBoxHeight([lines(18)], CHROME)).toBe(CODE_BOX_CAP); // 29 + 396 = 425, past the cap
    expect(codeBoxHeight([lines(17)], CHROME)).toBe(CHROME + lines(17)); // 29 + 374 = 403, under it
  });

  it("AC-2: shrinks back when code is deleted, never below the empty height", () => {
    const grown = codeBoxHeight([lines(12)], CHROME);
    expect(codeBoxHeight([lines(3)], CHROME)).toBeLessThan(grown);
    expect(codeBoxHeight([lines(3)], CHROME)).toBe(168);
  });

  it("a caller-given cap (the Feed Composer's own box) replaces 420; a cap below the floor yields the floor", () => {
    expect(codeBoxHeight([lines(30)], 0, Number.POSITIVE_INFINITY)).toBe(lines(30));
    expect(codeBoxHeight([lines(30)], 0, 100)).toBe(168);
  });

  it("ignores a broken measurement instead of growing to it", () => {
    expect(codeBoxHeight([Number.NaN, Number.POSITIVE_INFINITY, -5], CHROME)).toBe(168);
  });
});
