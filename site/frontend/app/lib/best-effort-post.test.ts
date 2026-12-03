// Unit tests for bestEffortPost — the bound on SessionTimeout's renew/logout calls
// (ADR-0018). The contract under test is "always settles": every failure mode must
// produce null rather than a pending promise, because both callers latch a
// re-entry flag before awaiting and nothing retries them.
//
// The HANGING case is the one that matters and the one the previous bare-fetch code
// got wrong. A rejected fetch was already handled; a request that never settles left
// an expired admin session on screen indefinitely.

import { describe, it, expect, vi, afterEach } from "vitest";
import { bestEffortPost } from "./best-effort-post";

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
});

describe("bestEffortPost", () => {
  it("returns the Response when the request succeeds", async () => {
    const response = new Response(null, { status: 204 });
    globalThis.fetch = vi.fn().mockResolvedValue(response);

    await expect(bestEffortPost("/api/auth/logout")).resolves.toBe(response);
  });

  it("returns a non-ok Response rather than null — the caller distinguishes them", async () => {
    // renew() treats null (transport failed, keep the session) differently from a
    // 401 (session gone server-side, log out). Collapsing both to null would turn a
    // network blip into a logout for a working admin.
    const response = new Response(null, { status: 401 });
    globalThis.fetch = vi.fn().mockResolvedValue(response);

    const res = await bestEffortPost("/api/auth/renew");
    expect(res).toBe(response);
    expect(res?.ok).toBe(false);
  });

  it("returns null when the request rejects (offline)", async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));

    await expect(bestEffortPost("/api/auth/logout")).resolves.toBeNull();
  });

  it("SETTLES to null when the request HANGS — the defect this exists to prevent", async () => {
    // A fetch that never resolves, honouring the abort signal the way the platform
    // does. With a bare unbounded fetch this promise would never settle, and the
    // caller's `disposed`/`renewing` flag would stay latched forever.
    globalThis.fetch = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "TimeoutError")),
          );
        }),
    ) as unknown as typeof fetch;

    const started = Date.now();
    await expect(bestEffortPost("/api/auth/logout", 50)).resolves.toBeNull();
    // Settled because of the bound, not because the request finished.
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("passes POST and an abort signal to fetch", async () => {
    const spy = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    globalThis.fetch = spy as unknown as typeof fetch;

    await bestEffortPost("/api/auth/renew");

    const [url, init] = spy.mock.calls[0];
    expect(url).toBe("/api/auth/renew");
    expect(init.method).toBe("POST");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });
});
