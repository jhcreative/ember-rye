import { moduleRegistry } from "../modules/index";
import { publicActionsFor, type AeoFeed, type AeoPage, type AeoSite } from "./aeo-artifacts";
import { CHROME_FETCH_TIMEOUT_MS } from "./fetch-bounds";
import { wordmarkFrom, type SiteNameSettings } from "./site-name";

// Reads everything the AEO artifacts describe from the same PUBLIC API the pages use
// (published-only — an anonymous read never sees a draft).
//
// BACKLOG-0236 — what this file used to do, and why it no longer does it. It rebuilt the site
// description on EVERY request, and asked each tag's feed separately, all at once (~27 backend
// calls per request on RSB). The artifacts' one-hour Cache-Control governs clients, not this
// server, and the four artifacts are usually fetched together. The fan-out exhausted the
// backend's DB pool and every page on the site 504ed until it drained. And a read that failed
// was treated as empty, so the damage was served as a 377-byte llms.txt with 200 and a one-hour
// cache. Three rules now:
//   1. ONE build, shared. A built description is kept in-process for AEO_CACHE_MS, and every
//      request that arrives while a build is running awaits that same build (single-flight).
//   2. A CONSTANT number of reads. Four, whatever the number of tags: the tag feeds come from
//      one summary read (`/api/feeds/tags`), never one read per tag.
//   3. Honest failure (PQ-5). If a read the description depends on fails, the build throws
//      AeoUnavailable and the artifact is a 503 with no-store. Never a 200 stub, never a partial
//      feed list served as complete. A failed build is not cached; the next request retries.
//
// NOTE what this does NOT read: PUBLIC_ADMIN_EMAIL. That is the account that built the site,
// and BACKLOG-0210 is the record of it being printed as the client's contact. The only contact
// source is `site_settings.contact_email`.

/**
 * How long one built description is served before the next request rebuilds it.
 *
 * Five minutes. The cost it bounds is tiny (four reads per window per server process), so the
 * window is set by the other side: an author who publishes a page and then opens llms.txt should
 * see it within minutes, not an hour. Clients may still hold a copy for the Cache-Control hour;
 * this window only decides how stale the SERVER's copy can be, and it is always shorter.
 */
export const AEO_CACHE_MS = 5 * 60 * 1000;

/** A read the site description depends on failed; the artifact must not be served. */
export class AeoUnavailable extends Error {
  constructor(what: string) {
    super(`AEO site description unavailable: ${what}`);
    this.name = "AeoUnavailable";
  }
}

type Read = { ok: true; data: unknown } | { ok: false; status: number | null };

// Every read takes the degrading bound: a backend that accepts and never answers must not hang
// the artifact. A timeout is a failure (status null), not an empty answer.
async function read(url: string): Promise<Read> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(CHROME_FETCH_TIMEOUT_MS) });
    if (!res.ok) return { ok: false, status: res.status };
    return { ok: true, data: (await res.json()) as unknown };
  } catch {
    return { ok: false, status: null };
  }
}

function required(r: Read, what: string): unknown {
  if (!r.ok) throw new AeoUnavailable(what);
  return r.data;
}

type Settings = SiteNameSettings & { contact_email?: string | null };

type Env = { PUBLIC_SITE_NAME: string; PUBLIC_SITE_DOMAIN?: string };

function itemsOf(data: unknown): number {
  if (data === null || typeof data !== "object") return 0;
  const items = (data as { items?: unknown }).items;
  return Array.isArray(items) ? items.length : 0;
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

type PageRow = {
  slug: string;
  title?: unknown;
  parent_slug?: unknown;
  is_home: boolean;
  meta_description?: unknown;
};

function isPageRow(row: unknown): row is PageRow {
  return (
    row !== null &&
    typeof row === "object" &&
    typeof (row as { slug?: unknown }).slug === "string" &&
    typeof (row as { is_home?: unknown }).is_home === "boolean"
  );
}

type TagFeedRow = { slug: string; name: string; item_count: number };

function isTagFeedRow(t: unknown): t is TagFeedRow {
  return (
    t !== null &&
    typeof t === "object" &&
    typeof (t as { slug?: unknown }).slug === "string" &&
    typeof (t as { name?: unknown }).name === "string" &&
    typeof (t as { item_count?: unknown }).item_count === "number"
  );
}

async function buildAeoSite(apiUrl: string, env: Env): Promise<AeoSite> {
  const [settingsRead, pagesRead, blogRead, tagFeedsRead] = await Promise.all([
    read(`${apiUrl}/api/site-settings`),
    read(`${apiUrl}/api/pages`),
    read(`${apiUrl}/api/modules/blog/feed`),
    read(`${apiUrl}/api/feeds/tags`),
  ]);

  const settingsData = required(settingsRead, "site settings");
  const pagesData = required(pagesRead, "pages");
  const tagFeedsData = required(tagFeedsRead, "tag feeds");
  // The blog feed is the one read that may be honestly absent: a 404 means the Blog module is
  // not installed on this instance. Any other failure means we do not know whether the blog
  // has posts, and a feed list that silently drops it is not complete.
  if (!blogRead.ok && blogRead.status !== 404) throw new AeoUnavailable("blog feed");
  const blogFeed = blogRead.ok ? blogRead.data : null;

  const settings: Settings | null =
    settingsData !== null && typeof settingsData === "object" ? (settingsData as Settings) : null;
  const name = wordmarkFrom(settings, env.PUBLIC_SITE_NAME);
  const contactEmail = str(settings?.contact_email) || null;

  const rows = Array.isArray(pagesData) ? pagesData.filter(isPageRow) : [];
  const home = rows.find((r) => r.is_home);
  const summary = str(home?.meta_description) || null;

  // Children emit their hierarchical path, matching sitemap.tsx exactly. Titles matter here in
  // a way they do not in sitemap.xml: this file is read as prose.
  const pages: AeoPage[] = rows
    .filter((r) => !r.is_home)
    .map((r) => {
      const parent = typeof r.parent_slug === "string" ? r.parent_slug : null;
      return {
        title: str(r.title) || r.slug,
        path: parent ? `${parent}/${r.slug}` : r.slug,
      };
    })
    .sort((a, b) => a.title.localeCompare(b.title));

  const feeds: AeoFeed[] = [];
  // Whole-blog feed (BLOG-08) — first, and only when the Blog module answers AND has posts.
  if (itemsOf(blogFeed) > 0) feeds.push({ title: `${name} — all posts`, path: "rss/blog" });

  // A tag's `published_count` counts tagged PAGES, not feed items (a product tag has pages and
  // an empty feed), so the feed's own item count decides. One read for every tag.
  const tagFeeds = Array.isArray(tagFeedsData) ? tagFeedsData.filter(isTagFeedRow) : [];
  for (const t of tagFeeds) {
    if (t.item_count > 0) feeds.push({ title: t.name, path: `rss/tag/${encodeURIComponent(t.slug)}` });
  }

  return {
    name,
    domain: env.PUBLIC_SITE_DOMAIN || "localhost",
    summary,
    contactEmail,
    pages,
    feeds,
    publicActions: publicActionsFor(Object.keys(moduleRegistry)),
  };
}

type Entry = { site: AeoSite; expires: number } | { building: Promise<AeoSite> };
const cache = new Map<string, Entry>();

/**
 * The site description the four AEO artifacts share: at most one build per AEO_CACHE_MS, and
 * one build in flight at a time, however many requests arrive together. Throws AeoUnavailable
 * when a read it depends on fails; that failure is never cached.
 */
export function loadAeoSite(apiUrl: string, env: Env): Promise<AeoSite> {
  const key = `${apiUrl}\n${env.PUBLIC_SITE_NAME}\n${env.PUBLIC_SITE_DOMAIN ?? ""}`;
  const hit = cache.get(key);
  if (hit && "building" in hit) return hit.building;
  if (hit && hit.expires > Date.now()) return Promise.resolve(hit.site);

  const building = buildAeoSite(apiUrl, env).then(
    (site) => {
      cache.set(key, { site, expires: Date.now() + AEO_CACHE_MS });
      return site;
    },
    (err: unknown) => {
      cache.delete(key);
      throw err;
    },
  );
  cache.set(key, { building });
  return building;
}

/** TEST ONLY — forget every built description. */
export function resetAeoCacheForTest(): void {
  cache.clear();
}

/**
 * The response every AEO route serves: the artifact with the one-hour client cache, or, when
 * the description cannot be built, an honest 503 that nothing may cache.
 */
export async function aeoArtifactResponse(
  apiUrl: string,
  env: Env,
  build: (site: AeoSite) => string,
  contentType: string,
): Promise<Response> {
  let site: AeoSite;
  try {
    site = await loadAeoSite(apiUrl, env);
  } catch (err) {
    if (!(err instanceof AeoUnavailable)) throw err;
    return new Response("Temporarily unavailable. Try again shortly.\n", {
      status: 503,
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
        "retry-after": "60",
      },
    });
  }
  return new Response(build(site), {
    headers: { "content-type": contentType, "cache-control": "public, max-age=3600" },
  });
}
