// Cesar's R2 (2026-12-01 cold review, PQ-5): a 429 is not always the person's fault. The bcrypt
// pool refuses with `Retry-After: 1` when the SITE is busy, and a first sign-in with the right
// password can meet it during a flood from other addresses. The per-person limiters send their
// window (60 s or more) or nothing. Each page reads Retry-After first: 5 seconds or less is the
// site's load; anything else keeps the per-person wording.
import { afterEach, describe, expect, it, vi } from "vitest";

import { exportFailureMessage } from "../components/SiteExport";
import { action as loginAction } from "../routes/login";
import { action as resetAction } from "../routes/reset-password";

function refusal(retryAfter: string | null): Response {
  const headers = new Headers({ "content-type": "application/json" });
  if (retryAfter !== null) headers.set("Retry-After", retryAfter);
  return new Response(
    JSON.stringify({ error: { code: "RATE_LIMITED", message: "ignored by the page" } }),
    { status: 429, headers },
  );
}

function post(path: string, body: unknown): Request {
  return new Request(`https://site.test${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const context = { apiUrl: "http://backend.test" };

async function signIn(retryAfter: string | null) {
  vi.stubGlobal("fetch", vi.fn(async () => refusal(retryAfter)));
  const args = { request: post("/login", { email: "a@b.test", password: "x" }), context };
  return loginAction(args as unknown as Parameters<typeof loginAction>[0]);
}

async function resetAccept(retryAfter: string | null) {
  vi.stubGlobal("fetch", vi.fn(async () => refusal(retryAfter)));
  const args = {
    request: post("/reset-password", { token: "t", new_password: "Long-enough-horse-1!" }),
    context,
  };
  return resetAction(args as unknown as Parameters<typeof resetAction>[0]);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("login: a busy site is not too many attempts", () => {
  it("says the site is busy when Retry-After is 1 (the bcrypt pool)", async () => {
    expect(await signIn("1")).toEqual({
      error: "The site is busy signing people in. Try again in a few seconds.",
    });
  });
  it("keeps the per-person wording for the login limiter (no Retry-After, or its window)", async () => {
    const perPerson = { error: "Too many attempts. Wait about a minute, then try again." };
    expect(await signIn(null)).toEqual(perPerson);
    expect(await signIn("60")).toEqual(perPerson);
  });
});

describe("reset-accept: a busy site is not too many attempts", () => {
  it("says the site is busy and the link still works when Retry-After is 1", async () => {
    expect(await resetAccept("1")).toEqual({
      error: "The site is busy right now. Try again in a few seconds. Your link still works.",
      retryable: true,
    });
  });
  it("keeps the per-person wording for the reset limiter", async () => {
    const perPerson = {
      error: "Too many attempts. Wait about a minute, then try again.",
      retryable: true,
    };
    expect(await resetAccept(null)).toEqual(perPerson);
    expect(await resetAccept("60")).toEqual(perPerson);
  });
});

describe("site export: a busy site is not too many export attempts", () => {
  it("says the site is busy when Retry-After is 1", () => {
    expect(exportFailureMessage(refusal("1"))).toBe(
      "The site is busy. Try again in a few seconds. The export was not created.",
    );
  });
  it("keeps the per-person wording for the export limiter's window", () => {
    expect(exportFailureMessage(refusal("300"))).toBe(
      "Too many export attempts. Try again in a few minutes.",
    );
  });
  it("still names a wrong password and a refused role", () => {
    expect(exportFailureMessage(new Response(null, { status: 401 }))).toBe(
      "That password is not correct. The export was not created.",
    );
    expect(exportFailureMessage(new Response(null, { status: 403 }))).toBe(
      "Your role does not permit exporting this site.",
    );
  });
});

describe("the threshold reads Retry-After honestly", () => {
  it("treats 5 as busy, 6 as per-person, and an HTTP-date as per-person", async () => {
    const busy = { error: "The site is busy signing people in. Try again in a few seconds." };
    const perPerson = { error: "Too many attempts. Wait about a minute, then try again." };
    expect(await signIn("5")).toEqual(busy);
    expect(await signIn("6")).toEqual(perPerson);
    expect(await signIn("Wed, 21 Oct 2026 07:28:00 GMT")).toEqual(perPerson);
  });
});
