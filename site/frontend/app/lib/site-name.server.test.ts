import { afterEach, describe, expect, it, vi } from "vitest";

import { CHROME_FETCH_TIMEOUT_MS } from "./fetch-bounds";
import { fetchWordmark } from "./site-name.server";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("fetchWordmark", () => {
  it("resolves the combined wordmark from the API", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ site_title: "Bloom", site_subtitle: "Integrated Health" }),
      })),
    );
    await expect(fetchWordmark("http://api", "Scaffolded")).resolves.toBe("Bloom Integrated Health");
  });

  // Public chrome. A feed channel or an AEO artifact degrades to the env name; it never 500s.
  it("degrades to the env name when the API is not OK", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, json: async () => ({}) })),
    );
    await expect(fetchWordmark("http://api", "Scaffolded")).resolves.toBe("Scaffolded");
  });

  it("degrades to the env name when the API throws", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("connection refused");
      }),
    );
    await expect(fetchWordmark("http://api", "Scaffolded")).resolves.toBe("Scaffolded");
  });

  // BACKLOG-0257 — a backend that accepts and never answers. The stub honours the signal the
  // way undici does; without a bound this promise never settles and the test times out.
  it("gives up after CHROME_FETCH_TIMEOUT_MS and degrades to the env name", async () => {
    let seen: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise((_resolve, reject) => {
            seen = init?.signal ?? undefined;
            seen?.addEventListener("abort", () => reject(seen?.reason));
          }),
      ),
    );
    const started = Date.now();
    await expect(fetchWordmark("http://api", "Scaffolded")).resolves.toBe("Scaffolded");
    expect(seen).toBeInstanceOf(AbortSignal);
    expect(Date.now() - started).toBeGreaterThanOrEqual(CHROME_FETCH_TIMEOUT_MS - 50);
  });
});
