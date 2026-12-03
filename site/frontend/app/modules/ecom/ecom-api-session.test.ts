// BACKLOG-0193 — the module's writes on a dead session. The contract: a 401 comes back as
// an honest `ok: false` (never shown — the seam has sent the page to /login), the seam is
// latched, and no write after it reaches the network. The old idiom returned a toast
// string and left the editor live; this pins that it cannot come back.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetSessionExpiredForTest, sessionIsExpired } from "../../lib/session-expired";
import { DRAFT_KEYS, putCommerceConfig, putFold, putTaxConfig, putVariants } from "./ecom-api";

const realFetch = globalThis.fetch;

beforeEach(() => {
  resetSessionExpiredForTest();
  vi.stubGlobal("window", {
    location: { pathname: "/workbench/x", search: "", assign: vi.fn() },
    sessionStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
  });
});

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.unstubAllGlobals();
});

function unauthorizedThenLogout() {
  return vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValue(new Response(null, { status: 204 }));
}

describe("ecom-api writes on a 401", () => {
  it("putFold: ok:false, no 'sign in again' toast text, the seam latched", async () => {
    globalThis.fetch = unauthorizedThenLogout();
    const result = await putFold("p1", { pitch: [], gallery_name: null });
    expect(result.ok).toBe(false);
    expect(result.message).not.toMatch(/sign in again/i);
    expect(sessionIsExpired()).toBe(true);
  });

  it("putVariants / putCommerceConfig / putTaxConfig take the same path", async () => {
    globalThis.fetch = unauthorizedThenLogout();
    expect((await putVariants("p1", [])).ok).toBe(false);
    expect(sessionIsExpired()).toBe(true);
    // Latched: these never reach fetch (one write + one logout so far).
    expect((await putCommerceConfig("thanks")).ok).toBe(false);
    expect((await putTaxConfig({ enabled: false, goods_enabled: false, events_enabled: false, rates: [] })).ok).toBe(false);
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  });

  it("the draft keys are spelled once, per surface", () => {
    expect(DRAFT_KEYS.fold("p1")).toBe("ecom:fold:p1");
    expect(DRAFT_KEYS.variants("p1")).toBe("ecom:variants:p1");
    expect(DRAFT_KEYS.sellable("p1")).toBe("ecom:sellable:p1");
    expect(DRAFT_KEYS.paidLine()).toBe("ecom:paid-line");
    expect(DRAFT_KEYS.config("/tax")).toBe("ecom:config:/tax");
  });
});
