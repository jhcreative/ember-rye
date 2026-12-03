import { describe, expect, it } from "vitest";
import { finePrintOf } from "./footer-fine-print";

describe("finePrintOf (FOOT-01)", () => {
  it("renders nothing for unset, null, or an all-blank panel (AC-FOOT.03)", () => {
    expect(finePrintOf(undefined)).toBeNull();
    expect(finePrintOf(null)).toBeNull();
    expect(finePrintOf({ title: "  ", columns: [[" "], []], lines: [""] })).toBeNull();
  });

  it("keeps only non-blank paragraphs and drops empty columns, preserving order", () => {
    const p = finePrintOf({ title: " The Fine Print ", columns: [["a", " "], [], ["b", "c"]], lines: ["", "d"] });
    expect(p).toEqual({ title: "The Fine Print", columns: [["a"], ["b", "c"]], lines: ["d"] });
  });

  it("tolerates a malformed shape from an older row without throwing", () => {
    expect(finePrintOf({ columns: "nope", lines: 3 })).toBeNull();
    expect(finePrintOf({ title: "T", columns: [["x", 4]] })).toEqual({ title: "T", columns: [["x"]], lines: [] });
  });
});
