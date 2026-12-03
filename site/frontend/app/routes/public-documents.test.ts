/**
 * BACKLOG-0240 AC-2 — a public machine-read document never serves a failed read as a smaller
 * success with a cache header.
 *
 * WHY THESE EXIST. sitemap.xml answered a home-only sitemap, and both RSS feeds an empty feed,
 * when their backend read failed, with `public, max-age` headers that told every crawler and
 * feed reader the smaller document WAS the site. That is the shape of 0236's 377-byte
 * llms.txt stub. Each case below drives the real route loader with a stubbed backend.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loader as robotsLoader } from "./robots";
import { loader as rssBlogLoader } from "./rss.blog";
import { loader as rssTagLoader } from "./rss.tag.$slug";
import { loader as sitemapLoader } from "./sitemap";

const API = "http://backend:8000";
const context = { apiUrl: API } as never;

type Reply = Response | "throw";
function backend(routes: Record<string, Reply>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const path = String(url).replace(API, "");
      const r = routes[path];
      if (r === undefined) return new Response("not stubbed", { status: 599 });
      if (r === "throw") throw new TypeError("fetch failed");
      return r.clone();
    }),
  );
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  vi.stubEnv("PUBLIC_API_URL", API);
  vi.stubEnv("PUBLIC_SITE_NAME", "Test Site");
  vi.stubEnv("PUBLIC_ADMIN_EMAIL", "a@b.com");
  vi.stubEnv("PUBLIC_SITE_DOMAIN", "example.com");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function expectUnavailable(res: Response) {
  expect(res.status).toBe(503);
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(res.headers.get("retry-after")).toBe("60");
}

describe("sitemap.xml (BACKLOG-0240)", () => {
  const args = { context, request: new Request("https://example.com/sitemap.xml"), params: {} } as never;
  it("an unreachable backend is a 503 no-store, not a home-only sitemap", async () => {
    backend({ "/api/pages": "throw" });
    expectUnavailable(await sitemapLoader(args));
  });
  it("a backend error is a 503 no-store", async () => {
    backend({ "/api/pages": new Response("boom", { status: 500 }) });
    expectUnavailable(await sitemapLoader(args));
  });
  it("BACKLOG-0447: the film read failing is a 503 too, never a sitemap that lost its films", async () => {
    backend({ "/api/pages": json([{ slug: "home", is_home: true }]), "/api/videos": "throw" });
    expectUnavailable(await sitemapLoader(args));
  });
  it("a good read is still the full, cacheable sitemap", async () => {
    backend({
      "/api/pages": json([
        { slug: "home", is_home: true, updated_at: "2026-09-01T00:00:00Z" },
        { slug: "about", is_home: false, updated_at: "2026-09-02T00:00:00Z", parent_slug: null },
      ]),
      "/api/videos": json([]), // BACKLOG-0447 AC-4: the films, read beside the pages
    });
    const res = await sitemapLoader(args);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=3600");
    expect(await res.text()).toContain("<loc>https://example.com/about</loc>");
  });
});

describe("robots.txt (BACKLOG-0240)", () => {
  const args = { context, request: new Request("https://example.com/robots.txt"), params: {} } as never;
  it("a failed blog read keeps the body (a 5xx robots.txt blocks crawling) but is not cached", async () => {
    backend({ "/api/modules/blog/feed": "throw" });
    const res = await robotsLoader(args);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.text()).toContain("Sitemap: https://example.com/sitemap.xml");
  });
  it("a 5xx from the blog read is degraded too", async () => {
    backend({ "/api/modules/blog/feed": new Response("boom", { status: 502 }) });
    expect((await robotsLoader(args)).headers.get("cache-control")).toBe("no-store");
  });
  it("a 404 means no blog: complete, cacheable, no feed line", async () => {
    backend({ "/api/modules/blog/feed": new Response("nf", { status: 404 }) });
    const res = await robotsLoader(args);
    expect(res.headers.get("cache-control")).toBe("public, max-age=3600");
    expect(await res.text()).not.toContain("rss/blog");
  });
});

describe("the RSS feeds (BACKLOG-0240; AC-08.05 honest empty re-read)", () => {
  const blogArgs = { context, request: new Request("https://example.com/rss/blog"), params: {} } as never;
  const tagArgs = {
    context,
    request: new Request("https://example.com/rss/tag/news"),
    params: { slug: "news" },
  } as never;
  const settings = json({ site_title: "Test Site" });

  it("/rss/blog: an unreachable backend is a 503, not an empty feed", async () => {
    backend({ "/api/modules/blog/feed": "throw", "/api/site-settings": settings });
    expectUnavailable(await rssBlogLoader(blogArgs));
  });
  it("/rss/blog: a backend error is a 503, not an empty feed cached for five minutes", async () => {
    backend({ "/api/modules/blog/feed": new Response("boom", { status: 500 }), "/api/site-settings": settings });
    expectUnavailable(await rssBlogLoader(blogArgs));
  });
  it("/rss/blog: a blog with no posts is still the honest empty 200", async () => {
    backend({ "/api/modules/blog/feed": json({ items: [] }), "/api/site-settings": settings });
    const res = await rssBlogLoader(blogArgs);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=300");
  });
  it("/rss/blog: no blog module is still a 404", async () => {
    backend({ "/api/modules/blog/feed": new Response("nf", { status: 404 }) });
    expect((await rssBlogLoader(blogArgs)).status).toBe(404);
  });
  it("/rss/tag/:slug: a backend error is a 503", async () => {
    backend({ "/api/feeds/tag/news": new Response("boom", { status: 500 }) });
    expectUnavailable(await rssTagLoader(tagArgs));
  });
  it("/rss/tag/:slug: an unreachable backend is a 503", async () => {
    backend({ "/api/feeds/tag/news": "throw" });
    expectUnavailable(await rssTagLoader(tagArgs));
  });
  it("/rss/tag/:slug: a tag with no posts is the honest empty 200", async () => {
    backend({ "/api/feeds/tag/news": json({ items: [] }) });
    expect((await rssTagLoader(tagArgs)).status).toBe(200);
  });
});
