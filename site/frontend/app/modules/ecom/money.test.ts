import { describe, expect, it } from "vitest";

import { centsToInput, inputToCents } from "./money";

// AC-E5.05 — "$19.99" ⇄ 1999 EXACTLY. The named test the story asks for: the price the
// author types must never arrive as 1998 or 2000. Every case here would pass under a
// float implementation only by luck; the loop at the bottom is the one that fails it.

describe("inputToCents", () => {
  it("converts the canonical amount exactly", () => {
    expect(inputToCents("19.99")).toBe(1999);
    expect(inputToCents("19.99")).not.toBe(1998);
    expect(inputToCents("19.99")).not.toBe(2000);
  });

  it("tolerates the currency symbol, spaces and thousands separators", () => {
    expect(inputToCents("$19.99")).toBe(1999);
    expect(inputToCents(" $1,299.00 ")).toBe(129900);
  });

  it("treats a single decimal digit as tenths of the major unit", () => {
    expect(inputToCents("19.9")).toBe(1990);
  });

  it("accepts a bare whole amount and a bare fraction", () => {
    expect(inputToCents("19")).toBe(1900);
    expect(inputToCents("19.")).toBe(1900);
    expect(inputToCents(".99")).toBe(99);
    expect(inputToCents("0")).toBe(0);
  });

  it("rejects — rather than rounds — anything that is not a clean amount", () => {
    expect(inputToCents("19.999")).toBeNull(); // never silently rounds to 2000
    expect(inputToCents("-5.00")).toBeNull(); // backend is ge=0
    expect(inputToCents("free")).toBeNull();
    expect(inputToCents("")).toBeNull();
    expect(inputToCents(".")).toBeNull();
  });
});

describe("centsToInput", () => {
  it("renders integer cents with the padded minor unit", () => {
    expect(centsToInput(1999)).toBe("19.99");
    expect(centsToInput(1990)).toBe("19.90");
    expect(centsToInput(5)).toBe("0.05");
    expect(centsToInput(0)).toBe("0.00");
  });

  it("has no honest rendering for a non-integer or negative value", () => {
    expect(centsToInput(19.99)).toBe("");
    expect(centsToInput(-1)).toBe("");
  });
});

describe("round trip", () => {
  it("is lossless across the whole minor-unit range (the float-error sweep)", () => {
    // 0.00 … 20.00 in one-cent steps: a parseFloat()*100 implementation drifts here.
    for (let cents = 0; cents <= 2000; cents += 1) {
      expect(inputToCents(centsToInput(cents))).toBe(cents);
    }
  });
});
