/**
 * BACKLOG-0257 — workbench loaders bound their backend reads, and SAY which fault it was.
 *
 * The lint rule (eslint-rules/fetch-timeout-scope.test.js) proves every workbench fetch has a
 * signal. These drive real loaders to prove the two things a rule cannot: the signal actually
 * reaches `fetch`, and a timed-out read is reported as a timeout, not as "Is the stack
 * running?" — a stuck backend and a stopped one send the reader to different places.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { boundedBy, backendFailureMessage, PAGE_FETCH_TIMEOUT_MS } from "../lib/fetch-bounds";
import { loader as alterationsLoader } from "./workbench.alterations";
import { loader as pagesLoader } from "./workbench.content.pages";
import { loader as tagsLoader } from "./workbench.content.tags";
import { loader as usersLoader } from "./workbench.users";

const API = "http://backend:8000";
const args = {
  context: { apiUrl: API },
  request: new Request("https://example.com/workbench"),
  params: {},
} as never;

const timeout = () => new DOMException("The operation was aborted due to timeout", "TimeoutError");

/** Records every call's signal; `fail` decides what each call does instead of answering. */
function backend(fail: () => Error) {
  const signals: (AbortSignal | undefined)[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      signals.push(init?.signal ?? undefined);
      throw fail();
    }),
  );
  return signals;
}

afterEach(() => vi.unstubAllGlobals());

describe("workbench loaders pass a bound to every backend read (BACKLOG-0257)", () => {
  it.each([
    ["pages", pagesLoader],
    ["tags", tagsLoader],
    ["users", usersLoader],
    ["alterations", alterationsLoader],
  ])("%s", async (_name, loader) => {
    const signals = backend(timeout);
    await (loader as (a: never) => Promise<unknown>)(args);
    expect(signals.length).toBeGreaterThan(0);
    for (const s of signals) expect(s).toBeInstanceOf(AbortSignal);
  });
});

describe("a timed-out read is reported as a timeout (BACKLOG-0257, DOD-5)", () => {
  it.each([
    ["pages", pagesLoader],
    ["tags", tagsLoader],
    ["users", usersLoader],
    ["alterations", alterationsLoader],
  ])("%s", async (_name, loader) => {
    backend(timeout);
    const out = (await (loader as (a: never) => Promise<{ error: string | null }>)(args)) as {
      error: string | null;
    };
    expect(out.error).toContain(`didn't answer within ${PAGE_FETCH_TIMEOUT_MS / 1000} s`);
    expect(out.error).not.toContain("Is the stack running?");
  });

  it("a refused connection still says the stack may be down", async () => {
    backend(() => new TypeError("fetch failed"));
    const out = (await (pagesLoader as (a: never) => Promise<{ error: string | null }>)(args)) as {
      error: string | null;
    };
    expect(out.error).toBe("Could not reach the backend. Is the stack running?");
  });
});

describe("fetch-bounds helpers", () => {
  it("backendFailureMessage keeps the caller's own words for an unreachable backend", () => {
    expect(backendFailureMessage(new TypeError("fetch failed"), 10_000, "No tags.")).toBe("No tags.");
    expect(backendFailureMessage(timeout(), 10_000, "No tags.")).toContain("within 10 s");
  });

  it("boundedBy aborts when the request does (a newer navigation)", () => {
    const nav = new AbortController();
    const s = boundedBy(nav.signal, 60_000);
    expect(s.aborted).toBe(false);
    nav.abort();
    expect(s.aborted).toBe(true);
  });

  it("boundedBy aborts on the timeout when the request never does", async () => {
    const s = boundedBy(new AbortController().signal, 20);
    await new Promise((r) => setTimeout(r, 60));
    expect(s.aborted).toBe(true);
    expect((s.reason as Error).name).toBe("TimeoutError");
  });
});
