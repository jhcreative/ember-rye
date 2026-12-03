// The post-login destination rule (routes/login.tsx safeNext): same-site absolute paths only.
import { describe, expect, it } from "vitest";

import { safeNext } from "../routes/login";

describe("safeNext", () => {
  it("honours a same-site path and falls back to /workbench otherwise", () => {
    expect(safeNext("/workbench/rockstar-woman?tab=sellable")).toBe("/workbench/rockstar-woman?tab=sellable");
    expect(safeNext(null)).toBe("/workbench");
    expect(safeNext("https://evil.example/")).toBe("/workbench");
  });
  it("refuses every scheme-relative spelling, including the backslash one browsers accept", () => {
    expect(safeNext("//evil.example")).toBe("/workbench");
    expect(safeNext("/\\evil.example")).toBe("/workbench");
    expect(safeNext("/\\/evil.example")).toBe("/workbench");
  });
});
