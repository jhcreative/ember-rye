// Unit coverage for the email client's config writes (email-api.ts) — EMAIL-F3 AC-F3.7.
//
// The one decision worth pinning here is the inert/clear distinction surviving the client:
// `write_config` treats ABSENT as "leave it alone" and "" as "clear", and the Site tab PUTs one
// field at a time. If a helper ever sent `undefined` (dropped by JSON.stringify) where it meant
// "", the checkout picker's "same as the signup form" choice would silently do nothing — a
// no-op that looks like success. Global `fetch` is stubbed (the blog-api.test posture).

import { afterEach, describe, expect, it, vi } from "vitest";

import { putCheckoutList, putDefaultList } from "./email-api";

function jsonResponse(body: unknown, ok = true, status = 200): Response {
  return { ok, status, json: async () => body } as unknown as Response;
}

function stubFetch(body: unknown) {
  const spy = vi.fn(async (_input: string, _init?: RequestInit) => jsonResponse(body));
  vi.stubGlobal("fetch", spy);
  return spy;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const CONFIG = {
  provider: "kit",
  configured: true,
  key_id: "k",
  default_list_ref: "9741938",
  checkout_list_ref: null,
  key_slots: [],
};

describe("putCheckoutList", () => {
  it("PUTs ONLY checkout_list_ref — the signup list is absent, so it is left alone", async () => {
    const spy = stubFetch({ ...CONFIG, checkout_list_ref: "5550000" });
    const cfg = await putCheckoutList("5550000");
    expect(cfg.checkout_list_ref).toBe("5550000");
    const [url, init] = spy.mock.calls[0];
    expect(url).toBe("/api/modules/email/config");
    expect(init?.method).toBe("PUT");
    expect(JSON.parse(String(init?.body))).toEqual({ checkout_list_ref: "5550000" });
  });

  it('sends "" for "same as the signup form" — a real clear, never an omitted key', async () => {
    const spy = stubFetch(CONFIG);
    await putCheckoutList("");
    const body = JSON.parse(String(spy.mock.calls[0][1]?.body));
    expect(body).toEqual({ checkout_list_ref: "" });
    expect("default_list_ref" in body).toBe(false);
  });
});

describe("putDefaultList", () => {
  it("never carries checkout_list_ref — a signup-list write cannot touch the checkout list", async () => {
    const spy = stubFetch(CONFIG);
    await putDefaultList("1112223");
    const body = JSON.parse(String(spy.mock.calls[0][1]?.body));
    expect(body).toEqual({ default_list_ref: "1112223" });
  });
});
