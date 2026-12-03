import { describe, expect, it } from "vitest";

import { displayTailorVersion } from "./tailor-version";

describe("BACKLOG-0162 — the version a reader of the site sees", () => {
  it("strips the -dirty suffix the scaffold stamps on an uncommitted build", () => {
    // rsb-977's stamp on 2026-09-16, exactly: an untracked font overlay made the build
    // honestly dirty, and the footer said so to visitors.
    expect(displayTailorVersion("0.9.77-dirty")).toBe("0.9.77");
  });

  it("leaves a clean stamp alone, and keeps the pre-stamp mock", () => {
    expect(displayTailorVersion("0.9.78")).toBe("0.9.78");
    expect(displayTailorVersion(undefined)).toBe("0.1.0");
  });

  it("strips only a trailing suffix — never a substring of a real version", () => {
    expect(displayTailorVersion("0.9.78-dirty-dirty")).toBe("0.9.78-dirty");
    expect(displayTailorVersion("dirty")).toBe("dirty");
  });
});
