/**
 * BACKLOG-0202 + BACKLOG-0203 — the `/tag/{slug}` loader's three answers, against a real `fetch`
 * target (the retired-route test's pattern):
 *   - no hub + a redirect row  → 301 to the row's target (the row answers before any fallback);
 *   - no hub + no row          → the honest 404, never a 302 to home (AC-UPM03.04);
 *   - a posts-only hub         → 301 to the module's collection; a mixed hub renders.
 * The registry is mocked with one collecting module, since the template's own is `{}`.
 */
import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../modules", () => ({
  moduleRegistry: {
    blog: {
      Component: () => null,
      tagCollectionHref: (pillar: string, tag: string) => `/${pillar}?tag=${tag}`,
    },
  },
}));

import { loader } from "../routes/tag.$slug";

const REDIRECTS: Record<string, string> = { "/tag/updates": "/tag/news" };
const HUBS: Record<string, unknown> = {
  posts: {
    tag: { slug: "posts", name: "Posts", color: null },
    pages: [
      { slug: "a", title: "A", url: "/blog/a", parent_slug: "blog", parent_module_key: "blog" },
      { slug: "b", title: "B", url: "/blog/b", parent_slug: "blog", parent_module_key: "blog" },
    ],
  },
  mixed: {
    tag: { slug: "mixed", name: "Mixed", color: null },
    pages: [
      { slug: "a", title: "A", url: "/blog/a", parent_slug: "blog", parent_module_key: "blog" },
      { slug: "about", title: "About", url: "/about", parent_slug: null, parent_module_key: null },
    ],
  },
};

let server: Server | null = null;

function api(): Promise<string> {
  return new Promise((resolve) => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://x");
      const hub = /^\/api\/tags\/([^/]+)\/pages$/.exec(url.pathname);
      const body =
        hub
          ? HUBS[hub[1]]
          : url.pathname === "/api/redirects/resolve"
            ? (() => {
                const hit = REDIRECTS[url.searchParams.get("path") ?? ""];
                return hit ? { old_path: url.searchParams.get("path"), new_path: hit } : undefined;
              })()
            : undefined;
      if (!body) {
        res.statusCode = 404;
        res.end("{}");
        return;
      }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(body));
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

async function run(apiUrl: string, slug: string): Promise<Response | unknown> {
  try {
    return await loader({
      request: new Request(`http://site.test/tag/${slug}`),
      params: { slug },
      context: { apiUrl, cspNonce: "" } as never,
    } as never);
  } catch (thrown) {
    if (thrown instanceof Response) return thrown;
    throw thrown;
  }
}

describe("tag route — no hub: the redirect map, then the honest 404 (BACKLOG-0202)", () => {
  it("answers a dead tag URL with its redirect row: 301 → the row's target", async () => {
    const res = (await run(await api(), "updates")) as Response;
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe("/tag/news");
  });
  it("404s — never a 302 to home — when no row names the path", async () => {
    const res = (await run(await api(), "ghost")) as Response;
    expect(res.status).toBe(404);
    expect(res.headers.get("location")).toBeNull();
  });
});

describe("tag route — one canonical listing per tag (BACKLOG-0203)", () => {
  it("301s a posts-only hub to the module's tag collection", async () => {
    const res = (await run(await api(), "posts")) as Response;
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe("/blog?tag=posts");
  });
  it("renders a mixed hub (it is the canonical listing for its pages)", async () => {
    const data = (await run(await api(), "mixed")) as { tag: { slug: string }; pages: unknown[] };
    expect(data.tag.slug).toBe("mixed");
    expect(data.pages).toHaveLength(2);
  });
});
