// The Traffic fetch layer's four outcomes (DOD-5) against a stubbed `fetch`: data, the 503 that
// must never render as zero, a timeout that surfaces as words, and a signal on every request.

import { afterEach, describe, expect, it, vi } from "vitest";

import { getTraffic, postIngest } from "./api.server";

const req = new Request("http://frontend/workbench/audience", { headers: { cookie: "tailor_session=abc" } });
const ingest = {
  state: "current",
  reason: null,
  finalized_through: "2026-09-28T19:00:00Z",
  gap_detected: false,
  taxonomy_version: "2026.09.28-1",
  behind_hours: 0,
};

function stub(impl: (url: string, init: RequestInit) => Promise<Response>) {
  const spy = vi.fn(impl);
  vi.stubGlobal("fetch", spy);
  return spy;
}

afterEach(() => vi.unstubAllGlobals());

describe("traffic fetch layer", () => {
  it("POSTs ingest with the viewer's cookie and a timeout signal", async () => {
    const spy = stub(async () => Response.json(ingest));
    const r = await postIngest("http://backend", req);
    expect(r).toEqual({ ok: true, data: ingest });
    const [url, init] = spy.mock.calls[0];
    expect(url).toBe("http://backend/api/analytics/traffic/ingest");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).cookie).toBe("tailor_session=abc");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("GETs the period's traffic with a timeout signal too", async () => {
    const spy = stub(async () => Response.json({ classes: [], ingest }));
    const r = await getTraffic("http://backend", req, "today");
    expect(r.ok).toBe(true);
    expect(spy.mock.calls[0][0]).toBe("http://backend/api/analytics/traffic?period=today");
    expect(spy.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  it("names the no-log 503 as its own kind, so it can't be drawn as zero traffic", async () => {
    stub(async () =>
      Response.json(
        {
          error: {
            code: "TRAFFIC_LOG_UNAVAILABLE",
            message: "The server access log is not readable on this box.",
          },
        },
        { status: 503 },
      ),
    );
    const r = await getTraffic("http://backend", req, "7d");
    expect(r).toEqual({
      ok: false,
      error: {
        kind: "log_unavailable",
        status: 503,
        message: "The server access log is not readable on this box.",
      },
    });
  });

  it("turns a hung backend into the timeout sentence instead of hanging", async () => {
    stub(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }),
    );
    const r = await getTraffic("http://backend", req, "7d", 20);
    expect(r).toEqual({
      ok: false,
      error: { kind: "timeout", status: null, message: "The server didn't answer in time." },
    });
  });

  it("keeps a 401 distinct so the loader can send the viewer to sign in", async () => {
    stub(async () => new Response(null, { status: 401 }));
    const r = await postIngest("http://backend", req);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe("unauthenticated");
  });

  it("refuses a 200 that isn't a traffic body rather than handing the view undefined", async () => {
    stub(async () => new Response("<html>gateway</html>", { status: 200 }));
    const r = await getTraffic("http://backend", req, "7d");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toBe("The server's answer couldn't be read.");
  });
});
