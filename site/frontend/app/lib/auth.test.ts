import { describe, expect, it } from "vitest";

import { isGatedPath, shouldBounceFromLogin } from "./auth";

describe("isGatedPath", () => {
  it("gates the exact prefix", () => {
    expect(isGatedPath("/workbench")).toBe(true);
    expect(isGatedPath("/ops")).toBe(true);
  });
  it("gates a sub-path", () => {
    expect(isGatedPath("/workbench/content/galleries")).toBe(true);
  });
  it("does not gate a lookalike path sharing the prefix's letters", () => {
    expect(isGatedPath("/workbench-tools")).toBe(false);
  });
  it("does not gate an unrelated public path", () => {
    expect(isGatedPath("/about")).toBe(false);
  });
});

describe("shouldBounceFromLogin", () => {
  // THE REGRESSION THIS GUARDS (found live, 2026-08-20/21): `/login`'s loader used to
  // bounce a visitor to `next` on cookie PRESENCE alone (`context.authed`), without ever
  // asking the backend whether the session was still valid. A session whose cookie is
  // still present but whose jti has gone stale (a sliding-session renewal race, or a
  // second login for the same account elsewhere) would then get redirected straight back
  // to the exact gated tab that had just 401'd and sent it here — an infinite `/login` ⇄
  // `<tab>` loop, reproduced live at 400-1000+ requests/sec. `meOk` is the real backend
  // confirmation (`/api/auth/me` returning 200 with that cookie forwarded); only it may
  // authorize the bounce.
  it("does NOT bounce on cookie presence alone — the exact bug", () => {
    expect(shouldBounceFromLogin(true, false)).toBe(false);
  });
  it("bounces only when the backend confirms the session is still valid", () => {
    expect(shouldBounceFromLogin(true, true)).toBe(true);
  });
  it("never bounces an anonymous visitor (no cookie)", () => {
    expect(shouldBounceFromLogin(false, false)).toBe(false);
    expect(shouldBounceFromLogin(false, true)).toBe(false);
  });
});

describe("isGatedPath ignores case, as the router does (Orly's N1, v1.1.10)", () => {
  it("gates /WORKBENCH, /Workbench/pages and /OPS like their lowercase forms", () => {
    for (const p of ["/WORKBENCH", "/Workbench/pages", "/Ops", "/OPS/health"]) {
      expect(isGatedPath(p), p).toBe(true);
    }
    expect(isGatedPath("/Workbench-tools")).toBe(false);
  });
});
