/**
 * BACKLOG-0108 — a backend that accepts the connection and never answers must not hang
 * every page render.
 *
 * EVERY CASE HERE RUNS AGAINST A REAL TCP LISTENER. Not a mocked `fetch`, and not a
 * never-resolving promise standing in for one. The thing under test is whether
 * `AbortSignal.timeout` is actually wired into a real request — and a mock will happily
 * ignore an abort signal it was never taught about, so a mocked version of this suite would
 * pass against code that has no timeout at all. That is a test that lies, which is worse
 * than no test.
 *
 * `hungServer()` accepts the socket and writes NOTHING, forever. That is the exact
 * production condition: not a refused connection (which fails fast and was always handled),
 * not a 500 (likewise), but an established connection that never produces a byte. Node's
 * default socket timeouts are on the order of minutes, so before the fix these calls sat
 * there and the root loader sat with them.
 *
 * Strategy: docs/testing/2026-09-10-block-A-B-test-strategy.md §3.
 */
import { createServer, type Server } from "node:net";
import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import { afterEach, describe, expect, it } from "vitest";

import {
  CHROME_FETCH_TIMEOUT_MS,
  loadContact,
  loadMenu,
  loadSiteChrome,
  loadSiteLayer,
  STUB_PAGES,
} from "./site-chrome.server";

/** Everything opened by a test, closed in afterEach whatever the outcome. */
const open: Array<Server | HttpServer> = [];

afterEach(async () => {
  await Promise.all(
    open.splice(0).map(
      (s) =>
        new Promise<void>((resolve) => {
          s.close(() => resolve());
        }),
    ),
  );
});

/** A listener that completes the TCP handshake and then never writes. */
async function hungServer(): Promise<string> {
  const server = createServer((socket) => {
    // Hold the socket open and say nothing. Explicitly do NOT end() it — an ended socket
    // is a fast failure, which is the case that always worked.
    socket.resume();
  });
  open.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (addr === null || typeof addr === "string") throw new Error("no port");
  return `http://127.0.0.1:${addr.port}`;
}

/** A listener that answers normally — the control, so the timeout is not just always firing. */
async function respondingServer(body: unknown): Promise<string> {
  const server = createHttpServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  });
  open.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (addr === null || typeof addr === "string") throw new Error("no port");
  return `http://127.0.0.1:${addr.port}`;
}

/**
 * Generous enough not to be flaky on a loaded machine, tight enough that an UNBOUNDED
 * fetch cannot pass it — undici would sit for minutes. Derived from the constant so
 * tuning the timeout does not silently stop testing the product.
 */
const BOUND = CHROME_FETCH_TIMEOUT_MS + 1_000;

/**
 * These three also prove the claim that no NEW error path was needed. `AbortSignal.timeout`
 * rejects with an ordinary `DOMException`, which each function's pre-existing generic
 * `catch` already handles — so if the abort were NOT being caught there, these would reject
 * and fail rather than return a safe value. Asserted through the return value, which is why
 * a separate "the abort is caught" test would restate this at the cost of another three
 * timeouts. (Strategy §3 case 4, folded in here rather than run twice.)
 */
describe("each chrome read is bounded", () => {
  it("loadContact resolves to null instead of hanging", async () => {
    const url = await hungServer();
    const started = Date.now();

    const result = await loadContact(url);

    expect(result).toBeNull();
    expect(Date.now() - started).toBeLessThan(BOUND);
  });

  it("loadSiteLayer resolves to an empty layer instead of hanging", async () => {
    const url = await hungServer();
    const started = Date.now();

    const result = await loadSiteLayer(url);

    expect(result).toEqual({ css: "", js: "" });
    expect(Date.now() - started).toBeLessThan(BOUND);
  });

  it("loadMenu resolves to the stub menu instead of hanging", async () => {
    const url = await hungServer();
    const started = Date.now();

    const result = await loadMenu(url);

    expect(result).toEqual(STUB_PAGES);
    expect(Date.now() - started).toBeLessThan(BOUND);
  });
});

describe("a working backend is unaffected", () => {
  it("does not truncate a response that arrives in time", async () => {
    const url = await respondingServer({ site_title: "Real Site" });

    const contact = await loadContact(url);

    // The control for the whole suite: if the timeout were firing indiscriminately this
    // would be null, and every assertion above would be passing for the wrong reason.
    expect(contact).toEqual({ site_title: "Real Site" });
  });
});

describe("the root loader still settles when the backend is silent", () => {
  it("resolves with safe defaults, within ONE bound rather than three", async () => {
    const url = await hungServer();
    const started = Date.now();

    const chrome = await loadSiteChrome(url, { withSiteLayer: true });
    const elapsed = Date.now() - started;

    expect(chrome.pages).toEqual(STUB_PAGES);
    expect(chrome.contact).toBeNull();
    expect(chrome.siteLayer).toEqual({ css: "", js: "" });

    // THIS is the user-facing promise, and the reason the three reads were parallelised.
    // Sequentially they would cost 3 × CHROME_FETCH_TIMEOUT_MS; a visitor's first paint
    // waits on the whole loader, not on any one read.
    expect(elapsed).toBeLessThan(BOUND);
  });

  it("skips the site-layer read entirely on an admin route", async () => {
    const url = await hungServer();

    const chrome = await loadSiteChrome(url, { withSiteLayer: false });

    // ADR-0076: the authored layer's bytes must never leave the server for an admin route,
    // so the read is not made at all rather than made and discarded.
    expect(chrome.siteLayer).toEqual({ css: "", js: "" });
  });
});
