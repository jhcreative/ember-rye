// GA-06 — the pageview beacon's client half. Covers the mint-on-null / echo-on-subsequent /
// reset-on-reload session semantics and the beacon request construction, all provable without
// a DOM (`vitest.config.ts` runs `environment: "node"` for this template). What is NOT covered
// here, and needs the PP-14 instance e2e pass instead (per the epic's own RTS-4 note that these
// are rendered-behavior claims): AC-GA-06.06 (a real route change in the mounted app firing a
// second beacon that carries the same server-minted id), and AC-GA-06.01 (zero client storage
// asserted against a real browser's `document.cookie`/localStorage/sessionStorage).

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  MAX_VISIBLE_SECONDS,
  buildLeaveBody,
  buildPageviewBody,
  getPageviewSessionId,
  resetPageviewSession,
  sendPageview,
  visibleSeconds,
} from "./pageview-beacon";

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
  resetPageviewSession();
  vi.restoreAllMocks();
});

describe("buildPageviewBody — the request shape, matching AnalyticsEventCreate", () => {
  it("sends session_id: null before any beacon has completed this visit", () => {
    resetPageviewSession();
    expect(buildPageviewBody("/about")).toEqual({
      event_type: "pageview",
      path: "/about",
      session_id: null,
    });
  });

  it("carries the path verbatim, whatever it is", () => {
    resetPageviewSession();
    expect(buildPageviewBody("/blog/first-post")).toMatchObject({ path: "/blog/first-post" });
  });
});

describe("sendPageview — session minting, echo, and best-effort failure handling", () => {
  it("mints: a fresh visit's first call sends null and holds the server's returned id", async () => {
    resetPageviewSession();
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ session_id: "server-minted-1" }), { status: 200 }),
    ) as unknown as typeof fetch;

    expect(getPageviewSessionId()).toBeNull();
    await sendPageview("/");

    const [, init] = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(JSON.parse(init.body as string)).toEqual({
      event_type: "pageview",
      path: "/",
      session_id: null,
    });
    expect(getPageviewSessionId()).toBe("server-minted-1");
  });

  it("echoes: a second call in the same visit sends the id held from the first response", async () => {
    resetPageviewSession();
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ session_id: "server-minted-1" }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ session_id: "server-minted-1" }), { status: 200 }),
      ) as unknown as typeof fetch;

    await sendPageview("/");
    await sendPageview("/about");

    const [, secondInit] = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[1];
    expect(JSON.parse(secondInit.body as string)).toEqual({
      event_type: "pageview",
      path: "/about",
      session_id: "server-minted-1",
    });
  });

  it("resets: simulating a hard reload/new tab drops the held id and the next call sends null again", async () => {
    resetPageviewSession();
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ session_id: "server-minted-1" }), { status: 200 }),
    ) as unknown as typeof fetch;
    await sendPageview("/");
    expect(getPageviewSessionId()).toBe("server-minted-1");

    resetPageviewSession(); // stands in for the new module instance a fresh tab/reload gets

    expect(getPageviewSessionId()).toBeNull();
    expect(buildPageviewBody("/")).toMatchObject({ session_id: null });
  });

  it("posts to /api/analytics/events with a JSON content-type", async () => {
    resetPageviewSession();
    const spy = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ session_id: "x" }), { status: 200 }));
    globalThis.fetch = spy as unknown as typeof fetch;

    await sendPageview("/contact");

    const [url, init] = spy.mock.calls[0];
    expect(url).toBe("/api/analytics/events");
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({ "Content-Type": "application/json" });
  });

  it("swallows a rejected fetch (offline) and leaves the held session id unchanged", async () => {
    resetPageviewSession();
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));

    await expect(sendPageview("/")).resolves.toBeUndefined();
    expect(getPageviewSessionId()).toBeNull();
  });

  it("swallows a non-OK response (e.g. 429 rate-limited) without adopting a session id from it", async () => {
    resetPageviewSession();
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: { code: "RATE_LIMITED", message: "slow down" } }), {
        status: 429,
      }),
    ) as unknown as typeof fetch;

    await sendPageview("/");
    expect(getPageviewSessionId()).toBeNull();
  });

  it("leaves a previously-held session id in place after a later call fails", async () => {
    resetPageviewSession();
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ session_id: "server-minted-1" }), { status: 200 }),
      )
      .mockRejectedValueOnce(new TypeError("Failed to fetch")) as unknown as typeof fetch;

    await sendPageview("/");
    expect(getPageviewSessionId()).toBe("server-minted-1");

    await sendPageview("/about");
    expect(getPageviewSessionId()).toBe("server-minted-1");
  });
});

// BACKLOG-0283b / ADR-0107 — the pure half of visible time.
describe("visibleSeconds", () => {
  it("counts the accumulated time plus the running visible stretch, in whole seconds", () => {
    expect(visibleSeconds(4_000, 10_000, 12_600)).toBe(6);
  });
  it("a hidden tab adds nothing while it's hidden", () => {
    expect(visibleSeconds(4_000, null, 99_999)).toBe(4);
  });
  it("caps at 30 minutes, the server's cap", () => {
    expect(visibleSeconds(0, 0, 3 * 60 * 60 * 1000)).toBe(MAX_VISIBLE_SECONDS);
    expect(MAX_VISIBLE_SECONDS).toBe(1800);
  });
  it("never goes negative on a clock that stepped back", () => {
    expect(visibleSeconds(0, 5_000, 1_000)).toBe(0);
  });
});

describe("buildLeaveBody", () => {
  it("is a page_leave carrying exactly its seconds and the in-memory session", () => {
    resetPageviewSession();
    expect(buildLeaveBody("/shop", 42)).toEqual({
      event_type: "page_leave",
      path: "/shop",
      session_id: null,
      meta: { seconds: 42 },
    });
  });
});
