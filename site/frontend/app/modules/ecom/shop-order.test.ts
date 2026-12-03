// BACKLOG-0194 — the console's reorder submits the Pages tab's contract: the FULL sibling
// order, scoped to the shop pillar, to PUT /api/pages/order. Nothing optimistic lives here —
// the console reloads from the server's verdict.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { moveInOrder } from "../../lib/page-tree";
import { resetSessionExpiredForTest } from "../../lib/session-expired";
import { putShopOrder } from "./ecom-api";

const realFetch = globalThis.fetch;

beforeEach(() => resetSessionExpiredForTest());
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("putShopOrder", () => {
  it("PUTs {parent_slug, order} to /api/pages/order — the Pages tab's exact body", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    globalThis.fetch = fetchMock;
    const order = moveInOrder(["oil", "balm", "soap"], 2, "up");
    expect(order).toEqual(["oil", "soap", "balm"]);
    const result = await putShopOrder("shop", order);
    expect(result.ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/pages/order");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual({ parent_slug: "shop", order: ["oil", "soap", "balm"] });
  });

  it("carries the server's own sentence on a 422", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: { message: "order must list every child" } }), { status: 422 }),
    );
    const result = await putShopOrder("shop", ["oil"]);
    expect(result).toMatchObject({ ok: false, message: "order must list every child" });
  });
});
