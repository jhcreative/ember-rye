import { describe, expect, it } from "vitest";

import { MAX_MILLIPERCENT, millipercentToInput, parseRate } from "./tax-format";

// The conversion between what a merchant types and what multiplies their customers' money.
// Every case below is a way a rate could end up stored as something other than what was meant.

describe("millipercentToInput", () => {
  it("shows the rate the way it was typed", () => {
    expect(millipercentToInput(5750)).toBe("5.75");
    expect(millipercentToInput(8875)).toBe("8.875");
  });

  it("drops trailing zeros rather than showing 8.000", () => {
    expect(millipercentToInput(8000)).toBe("8");
    expect(millipercentToInput(5700)).toBe("5.7");
  });

  it("renders zero as zero, not as blank", () => {
    // A merchant who files in a state at 0% must SEE the zero — blank would read as an
    // unfinished row and invite them to "fix" a rate that is already correct.
    expect(millipercentToInput(0)).toBe("0");
  });

  it("round-trips through parseRate", () => {
    for (const stored of [0, 1, 575, 5750, 8875, 100_000]) {
      const parsed = parseRate(millipercentToInput(stored));
      expect(parsed.ok).toBe(true);
      if (parsed.ok) expect(parsed.millipercent).toBe(stored);
    }
  });
});

describe("parseRate", () => {
  it("parses the common case exactly", () => {
    // 5.75 * 1000 is 5749.999999999999 in IEEE 754. Truncation would store 5749 — wrong in the
    // last place on every order, and invisible until someone reconciles a quarter.
    expect(parseRate("5.75")).toEqual({ ok: true, millipercent: 5750 });
    expect(parseRate("8.875")).toEqual({ ok: true, millipercent: 8875 });
    expect(parseRate("7")).toEqual({ ok: true, millipercent: 7000 });
  });

  it("accepts zero as a real declaration", () => {
    // "I file here and charge nothing" is a fact worth storing — and different from no row.
    expect(parseRate("0")).toEqual({ ok: true, millipercent: 0 });
  });

  it("strips a percent sign the merchant typed as a unit", () => {
    expect(parseRate("5.75%")).toEqual({ ok: true, millipercent: 5750 });
  });

  it("tolerates surrounding whitespace", () => {
    expect(parseRate("  5.75  ")).toEqual({ ok: true, millipercent: 5750 });
  });

  it("REFUSES a decimal comma rather than reading it as 5", () => {
    // `Number("5,75")` is NaN but `parseFloat` would give 5 — a rate ten times too small,
    // stored silently. This is the one a European-keyboard merchant actually types.
    const out = parseRate("5,75");
    expect(out.ok).toBe(false);
  });

  it("REFUSES an empty rate instead of treating it as zero", () => {
    // Empty is an unfinished row; zero is a claim. Saving one as the other invents the claim.
    expect(parseRate("").ok).toBe(false);
    expect(parseRate("   ").ok).toBe(false);
  });

  it("REFUSES more precision than the column holds", () => {
    // Silently rounding would store a number the merchant never agreed to.
    expect(parseRate("5.7551").ok).toBe(false);
  });

  it("REFUSES anything Number() would accept but nobody typed on purpose", () => {
    for (const junk of ["0x10", "1e3", "-5", "5.", ".5", "abc", "5 75", "Infinity"]) {
      expect(parseRate(junk).ok, junk).toBe(false);
    }
  });

  it("REFUSES a rate over 100%", () => {
    expect(parseRate("101").ok).toBe(false);
    // …and accepts the boundary, which the API and the DB CHECK also allow.
    expect(parseRate("100")).toEqual({ ok: true, millipercent: MAX_MILLIPERCENT });
  });

  it("gives an error a merchant can act on, never a bare 'invalid'", () => {
    const comma = parseRate("5,75");
    expect(comma.ok).toBe(false);
    if (!comma.ok) expect(comma.error).toMatch(/decimal point/i);
  });
});
