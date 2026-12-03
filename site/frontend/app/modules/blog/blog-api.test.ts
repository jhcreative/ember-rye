// Unit coverage for the blog client fetch helpers (blog-api.ts) — BLOG-13 AC-13.04.
//
// These two functions are the module's ONLY same-origin `fetch` callers, and each carries a
// real decision the instance e2e can't cheaply pin per-branch: the console reads ONE
// list-with-tags endpoint (BLOG-09 killed the per-post N+1); `createPost` posts the exact
// under_module_pillar / parent_slug shape past the ADR-0047 backstop. (The public index is now
// SERVER-WINDOWED from SSR props — the client index fetch and its tag-filter vocabulary were
// removed with the tag filter on 2026-07-27, so there is nothing left to unit-test there.)
// Global `fetch` is stubbed (node env — the blog-post-chrome.test posture, but over the
// module's real `fetch` call sites), so a wrong URL, a lost field, or a re-introduced N+1 fails
// HERE, fast, not only in the assembled e2e.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetSessionExpiredForTest } from "../../lib/session-expired";
import { createPost, fetchPostRows } from "./blog-api";

// A minimal stand-in for a `fetch` Response — the helpers touch only `.ok`, `.status`, `.json()`.
function jsonResponse(body: unknown, ok = true, status = 200): Response {
  return { ok, status, json: async () => body } as unknown as Response;
}

/** Install a `fetch` stub that returns `body` for any call, capturing (url, init). The explicit
 *  (input, init?) signature keeps `spy.mock.calls[i]` typed as a real [url, init] tuple. */
function stubFetch(body: unknown, ok = true, status = 200) {
  const spy = vi.fn(async (_input: string, _init?: RequestInit) => jsonResponse(body, ok, status));
  vi.stubGlobal("fetch", spy);
  return spy;
}

// The 401 case below latches the session-expired seam (BACKLOG-0193) — module state that
// vitest shares across cases — and its logout needs a `window` to redirect through.
beforeEach(() => {
  resetSessionExpiredForTest();
  vi.stubGlobal("window", {
    location: { pathname: "/workbench", search: "", assign: vi.fn() },
    sessionStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ── Tag-nav vocabulary (change #7) — /api/tags, published-only, name-sorted ──────
describe("fetchPostRows", () => {
  const listBody = {
    items: [
      {
        page_id: "pg-1",
        slug: "winter-tips",
        title: "Winter Tips",
        status: "published",
        created_at: "2026-07-01T12:00:00Z",
        tags: ["Plumbing", "HVAC"],
      },
      {
        page_id: "pg-2",
        slug: "untitled-post-abc123",
        title: "Untitled post",
        status: "draft",
        created_at: "2026-07-05T09:00:00Z",
        tags: [],
      },
    ],
  };

  it("reads the SINGLE /admin/posts endpoint exactly once — no per-post N+1", async () => {
    const spy = stubFetch(listBody);
    await fetchPostRows();
    // The whole point of BLOG-09: one editor-gated call for every post WITH its tags,
    // never a list-then-fetch-per-post fan-out. Exactly one request, to that endpoint.
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toBe("/api/modules/blog/admin/posts");
  });

  it("maps every row: page_id→pageId, tags batched, status preserved, date formatted", async () => {
    stubFetch(listBody);
    const rows = await fetchPostRows();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      pageId: "pg-1",
      slug: "winter-tips",
      title: "Winter Tips",
      status: "published",
      tags: ["Plumbing", "HVAC"],
    });
    // dateLabel is a formatted string derived from created_at (never "Invalid Date").
    expect(rows[0].dateLabel).toContain("2026");
    // A draft row surfaces its status verbatim (the console badges it) — every status listed.
    expect(rows[1].status).toBe("draft");
    expect(rows[1].tags).toEqual([]);
  });

  it("an unparseable created_at degrades to the raw value, never 'Invalid Date'", async () => {
    stubFetch({
      items: [
        { page_id: "p", slug: "s", title: "T", status: "draft", created_at: "not-a-date", tags: [] },
      ],
    });
    const rows = await fetchPostRows();
    expect(rows[0].dateLabel).toBe("not-a-date");
  });

  it("a non-200 (401 anonymous → the console error state) throws", async () => {
    stubFetch({}, false, 401);
    // fetchPostRows surfaces the failure so BlogAdmin can show its error state (AC-09.04).
    await expect(fetchPostRows()).rejects.toThrow(/401/);
  });
});

// ── +Post create-and-navigate: the exact ADR-0047 shape (AC-13.04 · AC-MA1.08) ──
describe("createPost", () => {
  it("POSTs the expected shape to /api/pages and returns the new slug", async () => {
    const spy = stubFetch({ slug: "untitled-post-xyz789" });
    const slug = await createPost("blog");

    expect(spy).toHaveBeenCalledTimes(1);
    const [url, init] = spy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/pages");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["content-type"]).toBe("application/json");

    const sent = JSON.parse(init.body as string);
    // The load-bearing fields: the create rides UNDER the pillar past the ADR-0047 backstop.
    expect(sent.parent_slug).toBe("blog");
    expect(sent.under_module_pillar).toBe(true);
    expect(sent.title).toBe("Untitled post");
    expect(sent.nav_area).toBe("header");
    // A fresh, collision-safe child slug is generated (unique suffix), not hardcoded.
    expect(sent.slug).toMatch(/^untitled-post-[a-z0-9]+$/);

    // The caller routes into the editor of the slug the BACKEND returned (not the sent one).
    expect(slug).toBe("untitled-post-xyz789");
  });

  it("roots the create under the caller's pillar slug (not a hardcoded 'blog')", async () => {
    const spy = stubFetch({ slug: "untitled-post-000000" });
    await createPost("journal");
    const sent = JSON.parse((spy.mock.calls[0][1] as RequestInit).body as string);
    expect(sent.parent_slug).toBe("journal");
  });

  it("a non-ok create throws a human message carrying the status", async () => {
    stubFetch({}, false, 422);
    await expect(createPost("blog")).rejects.toThrow(/422/);
  });
});
