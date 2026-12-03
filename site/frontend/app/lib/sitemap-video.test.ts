// BACKLOG-0447 AC-4 — the video sitemap. `/sitemap.xml` declares Google's video namespace and gives
// each published page one <video:video> per complete film, derived from the same blocks and the
// same `videoObject` as the page's JSON-LD (one source, as BACKLOG-0396). A page with no complete
// film gets none. An unreachable backend is still an honest 503 (BACKLOG-0240), never a sitemap
// that quietly lost its films.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loader } from "../routes/sitemap";

type LoaderArgs = Parameters<typeof loader>[0];

const ID = "dQw4w9WgXcQ";
const MID = "3cdd055a-1400-4574-91ba-38fcae0b1d5e";
const told = { description: "How a site is built.", upload_date: "2026-10-16" };

const PAGES = [
  { slug: "home", title: "Home", is_home: true, parent_slug: null, updated_at: "2026-10-21T10:00:00+00:00" },
  { slug: "about", title: "About", is_home: false, parent_slug: null, updated_at: "2026-10-20T10:00:00+00:00" },
  { slug: "a-post", title: "A post", is_home: false, parent_slug: "blog", updated_at: "2026-10-19T10:00:00+00:00" },
];
const VIDEOS = [
  {
    slug: "home",
    parent_slug: null,
    is_home: true,
    blocks: [
      {
        type: "video_gallery",
        aspect: "9:16",
        items: [
          { youtube_id: ID, title: "Tom & Jerry <live>", cover_media_id: MID, ...told, description: 'Say "hi" & <b>bye</b>' },
          { youtube_id: "TLR-DEMO-02", title: null, ...told }, // untitled: no entry
        ],
      },
    ],
  },
  { slug: "a-post", parent_slug: "blog", is_home: false, blocks: [{ type: "video", youtube_id: "TLR-DEMO-03", title: "Two", ...told }] },
  { slug: "about", parent_slug: null, is_home: false, blocks: [{ type: "video", youtube_id: "TLR-DEMO-04", title: "Undated" }] },
];

type Answer = unknown[] | "down" | "throw";

async function sitemap(pages: Answer, videos: Answer): Promise<Response> {
  const answer = (a: Answer) => {
    if (a === "throw") throw new TypeError("fetch failed");
    return a === "down" ? new Response("down", { status: 503 }) : new Response(JSON.stringify(a), { status: 200 });
  };
  const fetchMock = vi.fn(async (url: string) => (String(url).endsWith("/api/videos") ? answer(videos) : answer(pages)));
  vi.stubGlobal("fetch", fetchMock);
  return (await loader({ context: { apiUrl: "http://backend:8000" } } as unknown as LoaderArgs)) as Response;
}

describe("sitemap — video entries (BACKLOG-0447 AC-4)", () => {
  beforeEach(() => {
    vi.stubEnv("PUBLIC_API_URL", "http://backend:8000");
    vi.stubEnv("PUBLIC_SITE_NAME", "Rockstar Blends");
    vi.stubEnv("PUBLIC_ADMIN_EMAIL", "admin@example.com");
    vi.stubEnv("PUBLIC_SITE_DOMAIN", "rockstarblends.com");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("declares the video namespace", async () => {
    const xml = await (await sitemap(PAGES, VIDEOS)).text();
    expect(xml).toContain(
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:video="http://www.google.com/schemas/sitemap-video/1.1">',
    );
  });

  it("one <video:video> per complete film, under its page's <url>, escaped", async () => {
    const xml = await (await sitemap(PAGES, VIDEOS)).text();
    const home = /<url><loc>https:\/\/rockstarblends\.com\/<\/loc>[\s\S]*?<\/url>/.exec(xml)?.[0] ?? "";
    expect(home.match(/<video:video>/g)).toHaveLength(1);
    expect(home).toContain(`<video:thumbnail_loc>https://rockstarblends.com/api/media/${MID}?w=900</video:thumbnail_loc>`);
    expect(home).toContain("<video:title>Tom &amp; Jerry &lt;live&gt;</video:title>");
    expect(home).toContain("<video:description>Say &quot;hi&quot; &amp; &lt;b&gt;bye&lt;/b&gt;</video:description>");
    expect(home).toContain(`<video:player_loc>https://www.youtube.com/embed/${ID}</video:player_loc>`);
    expect(home).toContain("<video:publication_date>2026-10-16T12:00:00+00:00</video:publication_date>"); // W3C datetime with an offset
    expect(home).toContain("<lastmod>2026-10-21</lastmod>");

    const post = /<url><loc>https:\/\/rockstarblends\.com\/blog\/a-post<\/loc>[\s\S]*?<\/url>/.exec(xml)?.[0] ?? "";
    expect(post).toContain("<video:title>Two</video:title>");
  });

  it("a page with no complete film gets no video entries, and its url is unchanged", async () => {
    const xml = await (await sitemap(PAGES, VIDEOS)).text();
    expect(xml).toContain("<url><loc>https://rockstarblends.com/about</loc><lastmod>2026-10-20</lastmod></url>");
    expect(xml.match(/<video:video>/g)).toHaveLength(2);
  });

  it("no films anywhere: the namespace is declared and nothing else changes", async () => {
    const xml = await (await sitemap(PAGES, [])).text();
    expect(xml).not.toContain("<video:video>");
    expect(xml).toContain("<url><loc>https://rockstarblends.com/</loc><lastmod>2026-10-21</lastmod></url>");
  });

  it("the film list unreachable or malformed is a 503, like the page list (BACKLOG-0240)", async () => {
    for (const videos of ["down", "throw"] as const) {
      const res = await sitemap(PAGES, videos);
      expect(res.status).toBe(503);
      expect(res.headers.get("cache-control")).toContain("no-store");
    }
    const malformed = await sitemap(PAGES, { nope: true } as unknown as unknown[]);
    expect(malformed.status).toBe(503);
  });

  it("the page list unreachable is still a 503", async () => {
    expect((await sitemap("down", VIDEOS)).status).toBe(503);
  });
});
