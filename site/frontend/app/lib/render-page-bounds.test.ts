/**
 * BACKLOG-0137 — the page renderer's fetches are bounded, and the one that cannot degrade
 * answers 504 rather than hanging.
 *
 * SAME TECHNIQUE AS BACKLOG-0108, and for the same reason: a REAL listener, never a mocked
 * `fetch`. The condition under test is an established TCP connection that never produces a
 * byte, and a mock will happily ignore an abort signal it was never taught about — a mocked
 * version of this suite would pass against code with no timeout at all.
 */
import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";

import { CHROME_FETCH_TIMEOUT_MS, PAGE_FETCH_TIMEOUT_MS } from "./fetch-bounds";
import { renderPage } from "./render-page.server";

const open: Server[] = [];

afterEach(async () => {
  await Promise.all(
    open.splice(0).map((s) => new Promise<void>((r) => s.close(() => r()))),
  );
});

async function listen(handler: Parameters<typeof createServer>[1]): Promise<string> {
  const server = createServer(handler);
  open.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const a = server.address();
  if (a === null || typeof a === "string") throw new Error("no port");
  return `http://127.0.0.1:${a.port}`;
}

/** Accepts, and never writes. `fetch` waits for headers that never come. */
const silence = () => listen(() => {});

function req(path = "/whatever") {
  return new Request(`https://example.test${path}`);
}

describe("the page read, which cannot degrade", () => {
  it(
    "answers 504 instead of hanging when the backend never responds",
    async () => {
      const url = await silence();
      const started = Date.now();

      // renderPage -> fetchPage: the read at the heart of every public page.
      const thrown = await renderPage(url, "about", req("/about")).then(
        () => null,
        (e: unknown) => e,
      );
      const elapsed = Date.now() - started;

      expect(thrown).toBeInstanceOf(Response);
      const res = thrown as Response;

      // 504, not 500. The visitor's request did not fail because our code threw — our
      // upstream did not answer, and that distinction is what a monitor reads.
      expect(res.status).toBe(504);
      expect(res.statusText).toMatch(/too long to respond/i);

      // Bounded by the PAGE budget, not the chrome one. Before the fix this sat for
      // undici's socket default, which is minutes.
      expect(elapsed).toBeLessThan(PAGE_FETCH_TIMEOUT_MS + 2_000);
    },
    PAGE_FETCH_TIMEOUT_MS + 10_000,
  );

  it("is given a LONGER budget than the reads that can degrade", () => {
    // Pinned as a contract, not as trivia. Every other read has a documented safe value, so
    // an aggressive bound costs a feature; this one has none, and an aggressive bound here
    // would convert a slow-but-working page into a 504 — manufacturing outages out of load.
    // If someone ever collapses these to one number, this fails and says why.
    expect(PAGE_FETCH_TIMEOUT_MS).toBeGreaterThan(CHROME_FETCH_TIMEOUT_MS);
  });
});

describe("the six reads that CAN degrade", () => {
  it(
    "do not hold the render open when only they are hung",
    async () => {
      // A backend that answers the PAGE and goes silent on everything else — site-settings,
      // the feed/gallery registries, tags, the module index, redirects. Before this ticket
      // each of those was an unbounded await inside a successful render, so one sulking
      // endpoint hung a page whose own content had already arrived.
      const url = await listen((rq, rs) => {
        if (rq.url?.startsWith("/api/pages/")) {
          rs.writeHead(200, { "content-type": "application/json" });
          rs.end(
            JSON.stringify({
              id: "00000000-0000-0000-0000-000000000001",
              slug: "about",
              title: "About",
              status: "published",
              blocks: [],
              children: [],
            }),
          );
          return;
        }
        // everything else: accepted, never answered
      });

      const started = Date.now();
      const outcome = await renderPage(url, "about", req("/about")).then(
        () => "resolved",
        () => "rejected",
      );
      const elapsed = Date.now() - started;

      // Either outcome is acceptable — this asserts the BOUND, not the shape of the render.
      // What must not happen is that it sits there.
      expect(outcome).toMatch(/resolved|rejected/);
      expect(elapsed).toBeLessThan(CHROME_FETCH_TIMEOUT_MS * 3 + 2_000);
    },
    30_000,
  );
});
