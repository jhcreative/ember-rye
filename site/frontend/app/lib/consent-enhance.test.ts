import { describe, expect, it } from "vitest";

import { consentCopy } from "./consent-enhance";

// GA-05 / AC-GA-05.01 — the bar never claims a purpose that is not registered. The rendered
// half (show/hide, the click wiring) is proven on an instance: the DOM is not available here.
describe("consentCopy", () => {
  it("a GA-only site talks about analytics and says Allow", () => {
    const { copy, acceptLabel } = consentCopy(false, true);
    expect(copy).toContain("Google Analytics");
    expect(copy).not.toContain("remember");
    expect(acceptLabel).toBe("Allow");
  });

  it("a recognition-only site talks about remembering and says Remember me", () => {
    const { copy, acceptLabel } = consentCopy(true, false);
    expect(copy).toContain("remember your details");
    expect(copy).not.toContain("Google Analytics");
    expect(acceptLabel).toBe("Remember me");
  });

  it("both purposes name both, once each", () => {
    const { copy, acceptLabel } = consentCopy(true, true);
    expect(copy).toContain("remember your details");
    expect(copy).toContain("Google Analytics");
    expect(acceptLabel).toBe("Remember me");
  });

  it("carries no em or en dash in any combination (PQ-34)", () => {
    for (const [r, a] of [[false, true], [true, false], [true, true]] as const) {
      expect(consentCopy(r, a).copy).not.toMatch(/[\u2013\u2014]/);
    }
    expect(consentCopy(true, false).copy).toContain("Only for that. Nothing is sold or shared.");
  });
});
