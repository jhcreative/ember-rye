// BACKLOG-0198 — the Images tab's delete call reads the refusal's referrers and treats an
// unknown in-use answer as "offer nothing".

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetSessionExpiredForTest } from "./session-expired";
import { deleteMedia, fetchMediaInUse } from "./media-delete";

const realFetch = globalThis.fetch;

beforeEach(() => {
  resetSessionExpiredForTest();
  vi.stubGlobal("window", {
    location: {
      pathname: "/workbench/x/media/images",
      search: "",
      assign: vi.fn(),
    },
    sessionStorage: {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    },
  });
});

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.unstubAllGlobals();
});

describe("deleteMedia", () => {
  it("204 → ok", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 204 }));
    expect((await deleteMedia("m1")).ok).toBe(true);
  });

  it("409 MEDIA_IN_USE → the referrers, verbatim", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            code: "MEDIA_IN_USE",
            message: "That image is still in use.",
            details: {
              referrers: [
                {
                  kind: "page_hero",
                  label: "Page: About — hero",
                  href: "/workbench/about",
                },
              ],
            },
          },
        }),
        { status: 409, headers: { "content-type": "application/json" } },
      ),
    );
    const result = await deleteMedia("m1");
    expect(result.ok).toBe(false);
    expect(result.referrers).toEqual([
      {
        kind: "page_hero",
        label: "Page: About — hero",
        href: "/workbench/about",
      },
    ]);
    expect(result.message).toBe("That image is still in use.");
  });

  it("a non-JSON failure is a message, not a throw", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(new Response("nope", { status: 500 }));
    const result = await deleteMedia("m1");
    expect(result.ok).toBe(false);
    expect(result.referrers).toBeUndefined();
  });
});

describe("fetchMediaInUse", () => {
  it("returns the index", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        new Response(
          JSON.stringify({ a: [{ kind: "k", label: "l", href: null }] }),
          { status: 200 },
        ),
      );
    expect(await fetchMediaInUse()).toEqual({
      a: [{ kind: "k", label: "l", href: null }],
    });
  });
  it("an error is an EMPTY index — no Delete is offered on a guess", async () => {
    globalThis.fetch = vi
      .fn()
      .mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await fetchMediaInUse()).toEqual({});
  });
});
