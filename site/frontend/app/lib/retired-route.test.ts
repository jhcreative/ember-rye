/**
 * BACKLOG-0184 — a retired URL of ANY depth reaches the redirect resolver.
 *
 * Two things are proven, at the two altitudes where the bug lived: (1) `routes.ts` ends
 * with the splat, after the one- and two-segment page routes, so a three-segment path
 * matches SOMETHING whose loader asks the map; (2) the splat's loader does what a page
 * loader does on a miss — 301 on a stored rule, the honest 404 otherwise, never home —
 * against a real `fetch` target, one path per segment count.
 */
import { createServer, type Server } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { loader } from "../routes/retired";

const APP = join(dirname(fileURLToPath(import.meta.url)), "..");
const ROUTES_TS = readFileSync(join(APP, "routes.ts"), "utf8");

const RULES: Record<string, string> = {
  "/the-blog/category/science": "/tag/science",
  "/the-blog/page/2": "/blog",
  "/the-blog/author/heather/page/3": "/blog",
  "/old-product": "/shop/old-product",
  "/old/product": "/shop/old-product",
};

let server: Server | null = null;

function redirectsApi(): Promise<string> {
  return new Promise((resolve) => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://x");
      const path = url.searchParams.get("path") ?? "";
      const hit = RULES[path];
      if (url.pathname !== "/api/redirects/resolve" || !hit) {
        res.statusCode = 404;
        res.end("{}");
        return;
      }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ old_path: path, new_path: hit }));
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server!.address();
      resolve(`http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`);
    });
  });
}

afterEach(() => {
  server?.close();
  server = null;
});

async function run(apiUrl: string, path: string): Promise<Response> {
  try {
    await loader({
      request: new Request(`http://site.test${path}`),
      params: { "*": path.slice(1) },
      context: { apiUrl, cspNonce: "" } as never,
    } as never);
  } catch (thrown) {
    if (thrown instanceof Response) return thrown;
    throw thrown;
  }
  throw new Error("the splat loader must always throw — a redirect or a 404");
}

describe("routes.ts — the splat is declared, and last", () => {
  it("declares a `*` route after the :slug and :parentSlug/:childSlug pages", () => {
    const splat = ROUTES_TS.indexOf('route("*", "routes/retired.tsx")');
    const one = ROUTES_TS.indexOf('route(":slug", "routes/page.tsx")');
    const two = ROUTES_TS.indexOf('route(":parentSlug/:childSlug", "routes/page.child.tsx")');
    expect(splat).toBeGreaterThan(one);
    expect(splat).toBeGreaterThan(two);
    expect(ROUTES_TS.slice(splat).trim()).toMatch(/^route\("\*", "routes\/retired\.tsx"\),\s*\] satisfies RouteConfig;/);
  });
});

describe("the splat loader — 301 on a stored rule, the honest 404 otherwise", () => {
  it("resolves a retired path at every depth: one, two, three and five segments", async () => {
    const api = await redirectsApi();
    for (const [old, target] of Object.entries(RULES)) {
      const res = await run(api, old);
      expect(res.status, old).toBe(301);
      expect(res.headers.get("location"), old).toBe(target);
    }
  });
  it("carries the query string through (AC-R1.07)", async () => {
    const api = await redirectsApi();
    const res = await run(api, "/the-blog/page/2?utm=x");
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe("/blog?utm=x");
  });
  it("404s — never home — on a deep path with no rule, and on a redirects-API failure", async () => {
    const api = await redirectsApi();
    expect((await run(api, "/the-blog/category/nothing-here")).status).toBe(404);
    // The API is gone: the honest 404 the visitor would have got anyway, not a 500.
    server?.close();
    server = null;
    expect((await run("http://127.0.0.1:9", "/the-blog/category/science")).status).toBe(404);
  });
});
