// BACKLOG-0224 — the home <url> carries its own <lastmod> (Madi F-19: 66 of 67 entries on
// rockstarblends.com had one; the home, emitted separately as "/", did not).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loader } from "../routes/sitemap";

type LoaderArgs = Parameters<typeof loader>[0];

function pagesResponse(rows: unknown[]): Response {
  return new Response(JSON.stringify(rows), { status: 200 });
}

async function sitemap(rows: unknown[] | null): Promise<string> {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      rows === null
        ? new Response("down", { status: 503 })
        : pagesResponse(rows),
    ),
  );
  const res = (await loader({
    context: { apiUrl: "http://backend:8000" },
  } as unknown as LoaderArgs)) as Response;
  return res.text();
}

const home = {
  slug: "home",
  is_home: true,
  parent_slug: null,
  updated_at: "2026-09-23T18:04:11.123456+00:00",
};
const about = {
  slug: "about",
  is_home: false,
  parent_slug: null,
  updated_at: "2026-09-20T09:00:00+00:00",
};

describe("sitemap — the home entry's lastmod (BACKLOG-0224)", () => {
  beforeEach(() => {
    // parseEnv's required three, plus the domain the sitemap roots its URLs on.
    vi.stubEnv("PUBLIC_API_URL", "http://backend:8000");
    vi.stubEnv("PUBLIC_SITE_NAME", "Rockstar Blends");
    vi.stubEnv("PUBLIC_ADMIN_EMAIL", "admin@example.com");
    vi.stubEnv("PUBLIC_SITE_DOMAIN", "rockstarblends.com");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("the home URL carries the home page's own updated_at date", async () => {
    const xml = await sitemap([home, about]);
    expect(xml).toContain(
      "<url><loc>https://rockstarblends.com/</loc><lastmod>2026-09-23</lastmod></url>",
    );
    // …and every other page is unchanged.
    expect(xml).toContain(
      "<url><loc>https://rockstarblends.com/about</loc><lastmod>2026-09-20</lastmod></url>",
    );
    // The home row is still emitted once, as "/", never as "/home".
    expect(xml).not.toContain("https://rockstarblends.com/home");
  });

  it("no home row → no lastmod, never one invented from the request time", async () => {
    const xml = await sitemap([about]);
    expect(xml).toContain("<url><loc>https://rockstarblends.com/</loc></url>");
  });

  // BACKLOG-0240 replaced this case's old rule ("an unreachable API still lists the home URL").
  // A home-only sitemap cached for an hour told crawlers it was the whole site. The failed read
  // is now an honest 503 (routes/public-documents.test.ts), so here it lists nothing at all.
  it("an unreachable API no longer serves a home-only sitemap (BACKLOG-0240)", async () => {
    const xml = await sitemap(null);
    expect(xml).not.toContain("<urlset");
  });

  it("a home row with no updated_at → no lastmod", async () => {
    const { updated_at: _drop, ...bare } = home;
    const xml = await sitemap([bare]);
    expect(xml).toContain("<url><loc>https://rockstarblends.com/</loc></url>");
  });
});
