// Unit tests for the session-expired seam (BACKLOG-0193). The contract under test is
// "a 401 through the workbench logs you out — once, with the words kept": the redirect
// fires exactly once per document, the draft is on disk before it, later calls never touch
// the network, and the two moments `SessionTimeout` verifies with the server treat a
// transport failure as NOT a logout.
//
// vitest runs node-only here (no component tooling): `window` and `sessionStorage` are
// stubbed with the smallest objects the seam reads.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  claimKeptDrafts,
  clearKeptDrafts,
  keepDraft,
  loginHref,
  onSessionExpired,
  resetSessionExpiredForTest,
  sessionIsExpired,
  takeDraft,
  verifySession,
  workbenchFetch,
} from "./session-expired";

const realFetch = globalThis.fetch;

function stubWindow(): { assign: ReturnType<typeof vi.fn>; store: Map<string, string> } {
  const assign = vi.fn();
  const store = new Map<string, string>();
  vi.stubGlobal("window", {
    location: { pathname: "/workbench/rockstar-woman", search: "?tab=sellable", assign },
    sessionStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
    },
  });
  return { assign, store };
}

beforeEach(() => {
  resetSessionExpiredForTest();
});

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("loginHref", () => {
  it("carries the current page (path + search) as ?next", () => {
    stubWindow();
    expect(loginHref()).toBe("/login?next=%2Fworkbench%2Frockstar-woman%3Ftab%3Dsellable");
  });
});

describe("keepDraft / takeDraft", () => {
  it("round-trips a value once — the second take is empty", () => {
    stubWindow();
    keepDraft("ecom:fold:p1", { pitch: "the words" });
    expect(takeDraft<{ pitch: string }>("ecom:fold:p1")).toEqual({ pitch: "the words" });
    expect(takeDraft("ecom:fold:p1")).toBeNull();
  });

  it("returns null and never throws when storage is unavailable", () => {
    vi.stubGlobal("window", {
      sessionStorage: {
        getItem: () => {
          throw new Error("SecurityError");
        },
        setItem: () => {
          throw new Error("QuotaExceededError");
        },
        removeItem: () => undefined,
      },
    });
    expect(() => keepDraft("k", 1)).not.toThrow();
    expect(takeDraft("k")).toBeNull();
  });
});

describe("workbenchFetch", () => {
  it("passes a non-401 response through untouched and does not log out", async () => {
    const { assign } = stubWindow();
    const res = new Response("{}", { status: 422 });
    globalThis.fetch = vi.fn().mockResolvedValue(res);

    await expect(workbenchFetch("/api/x", { method: "PUT" })).resolves.toBe(res);
    expect(sessionIsExpired()).toBe(false);
    expect(assign).not.toHaveBeenCalled();
  });

  it("sends same-origin credentials by default and lets the caller override", async () => {
    stubWindow();
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    globalThis.fetch = fetchMock;

    await workbenchFetch("/api/x");
    await workbenchFetch("/api/y", { credentials: "include" });
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ credentials: "same-origin" });
    expect(fetchMock.mock.calls[1][1]).toMatchObject({ credentials: "include" });
  });

  it("on a 401: returns the 401, latches, logs out ONCE and redirects to /login?next", async () => {
    const { assign } = stubWindow();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 401 })) // the save
      .mockResolvedValueOnce(new Response(null, { status: 204 })); // the logout POST
    globalThis.fetch = fetchMock;

    const res = await workbenchFetch("/api/modules/ecom/sellables/p1/fold", { method: "PUT" });
    expect(res.status).toBe(401);
    expect(sessionIsExpired()).toBe(true);
    // The logout and the redirect settle on the next turns of the loop.
    await vi.waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(assign).toHaveBeenCalledWith("/login?next=%2Fworkbench%2Frockstar-woman%3Ftab%3Dsellable");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toBe("/api/auth/logout");
  });

  it("after the latch, later calls short-circuit to a synthetic 401 without the network", async () => {
    const { assign } = stubWindow();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    globalThis.fetch = fetchMock;

    await workbenchFetch("/api/first");
    const second = await workbenchFetch("/api/second", { method: "PUT" });
    const third = await workbenchFetch("/api/third");
    expect(second.status).toBe(401);
    expect(third.status).toBe(401);
    await vi.waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    // ONE save + ONE logout — the second and third never reached fetch.
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("a form's keepDraft in the microtask after its await lands BEFORE the redirect", async () => {
    // The ordering the forms rely on: the seam's redirect waits on the logout round trip;
    // the caller's continuation runs first. Proven here rather than assumed.
    const { assign, store } = stubWindow();
    const order: string[] = [];
    globalThis.fetch = vi.fn().mockImplementation((url: string) => {
      if (url === "/api/auth/logout") {
        return new Promise((resolve) => setTimeout(() => resolve(new Response(null, { status: 204 })), 0));
      }
      return Promise.resolve(new Response(null, { status: 401 }));
    });
    assign.mockImplementation(() => order.push("redirect"));

    const res = await workbenchFetch("/api/save", { method: "PUT" });
    if (!res.ok && sessionIsExpired()) {
      keepDraft("ecom:fold:p1", { pitch: "kept" });
      order.push("draft");
    }
    await vi.waitFor(() => expect(assign).toHaveBeenCalled());
    expect(order).toEqual(["draft", "redirect"]);
    expect(store.get("tlr:draft:ecom:fold:p1")).toBe(JSON.stringify({ pitch: "kept" }));
  });

  it("redirects even when the logout POST fails or hangs (bounded)", async () => {
    const { assign } = stubWindow();
    globalThis.fetch = vi.fn().mockImplementation((url: string) => {
      if (url === "/api/auth/logout") return Promise.reject(new TypeError("Failed to fetch"));
      return Promise.resolve(new Response(null, { status: 401 }));
    });
    await workbenchFetch("/api/save");
    await vi.waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
  });
});

describe("onSessionExpired", () => {
  it("is idempotent — a second call while the first is in flight does nothing", async () => {
    const { assign } = stubWindow();
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    await Promise.all([onSessionExpired(), onSessionExpired()]);
    expect(assign).toHaveBeenCalledTimes(1);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });
});

describe("verifySession", () => {
  it("a 401 from /api/auth/me is the same logout", async () => {
    const { assign } = stubWindow();
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    await verifySession();
    expect(sessionIsExpired()).toBe(true);
    expect(assign).toHaveBeenCalledTimes(1);
  });

  it("a 200 leaves the session alone", async () => {
    const { assign } = stubWindow();
    globalThis.fetch = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    await verifySession();
    expect(sessionIsExpired()).toBe(false);
    expect(assign).not.toHaveBeenCalled();
  });

  it("a transport failure is NOT a logout — a blip must never throw a working admin out", async () => {
    const { assign } = stubWindow();
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    await verifySession();
    expect(sessionIsExpired()).toBe(false);
    expect(assign).not.toHaveBeenCalled();
  });

  it("does nothing once the seam is latched", async () => {
    stubWindow();
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    await onSessionExpired();
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockClear();
    await verifySession();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

// BACKLOG-0462 — a kept draft is a whole page body, and it outlived a sign-out: the next person
// signed in in the same tab could be offered the last person's unsaved change.
describe("kept drafts belong to the person signed in (BACKLOG-0462)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("clearKeptDrafts forgets drafts in every namespace a form keeps them in", () => {
    const { store } = stubWindow();
    keepDraft("page-changed:42", { body: "A's words" });
    store.set("editor:about", JSON.stringify({ title: "A's title" }));
    store.set("ecom:sellable:42", "{}");
    store.set("site-galleries", "{}");
    clearKeptDrafts();
    expect(store.size).toBe(0);
  });

  it("the same person signing in again keeps their drafts (the 401 floor)", () => {
    const { store } = stubWindow();
    claimKeptDrafts("a@example.com");
    keepDraft("page-changed:42", { body: "A's words" });
    claimKeptDrafts(" A@Example.com ");
    expect(takeDraft("page-changed:42")).toEqual({ body: "A's words" });
    expect(store.get("tlr:draft-owner")).toBe("a@example.com");
  });

  it("someone else signing in clears them before anything can offer them", () => {
    const { store } = stubWindow();
    claimKeptDrafts("a@example.com");
    keepDraft("page-changed:42", { body: "A's words" });
    store.set("editor:about", "{}");
    claimKeptDrafts("b@example.com");
    expect(takeDraft("page-changed:42")).toBeNull();
    expect(store.has("editor:about")).toBe(false);
    expect(store.get("tlr:draft-owner")).toBe("b@example.com");
  });

  it("drafts with no recorded owner are cleared: we can't say whose they are", () => {
    stubWindow();
    keepDraft("page-changed:42", { body: "unknown" });
    claimKeptDrafts("b@example.com");
    expect(takeDraft("page-changed:42")).toBeNull();
  });

  it("an empty email claims nothing", () => {
    const { store } = stubWindow();
    keepDraft("page-changed:42", { body: "A's words" });
    claimKeptDrafts("  ");
    expect(store.size).toBe(1);
  });

  it("the sign-out form and the login form are wired to it", () => {
    const app = fileURLToPath(new URL("..", import.meta.url));
    const signOut = readFileSync(`${app}components/SignOutForm.tsx`, "utf8");
    expect(signOut).toMatch(/action="\/logout"[\s\S]{0,80}onSubmit=\{clearKeptDrafts\}/);
    expect(readFileSync(`${app}root.tsx`, "utf8")).toMatch(/<SignOutForm \/>/);
    const login = readFileSync(`${app}routes/login.tsx`, "utf8");
    expect(login).toMatch(/claimKeptDrafts\(json\.email\);\s*fetcher\.submit/);
  });
});
