import type { Route } from "./+types/rss.tag.$slug";
import { parseEnv } from "../lib/env.server";
import { PAGE_FETCH_TIMEOUT_MS } from "../lib/fetch-bounds";
import { documentUnavailable } from "../lib/public-documents.server";
import { buildTagRss, type RssFeedItem } from "../lib/rss-feed";

// Outbound syndication (ADR-0034) — the RSS 2.0 feed for a core tag: every installed
// module's items placed in that tag, newest-first. A resource route (loader only), the
// outbound sibling of sitemap.xml / llms.txt. It reads the merged records from the backend
// (context.apiUrl, same-origin — never a caller URL, matching the SSRF posture), maps the
// open field-maps onto the RSS item shape, and hands them to the pure buildTagRss()
// serializer (app/lib/rss-feed.ts, unit-tested).

// A backend syndication record is an open field-map carrying the well-known feed keys
// (title / link / description / image_url / published_at). Everything optional — a module
// returns what it has; the serializer omits what's absent.
type FeedRecord = Record<string, unknown>;
interface FeedData {
  name: string;
  status: string;
  items: FeedRecord[];
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

// Map an open backend record onto the RSS item shape the serializer understands. guid falls
// back to link → title so every item has a stable id even without a per-item URL.
function toRssItem(rec: FeedRecord): RssFeedItem {
  const link = str(rec.link);
  const title = str(rec.title);
  const published = rec.published_at;
  return {
    title,
    link,
    guid: link || title,
    description_text: str(rec.description),
    pub_date: typeof published === "string" ? published : null,
  };
}

export async function loader({ params, context }: Route.LoaderArgs) {
  const env = parseEnv();
  const base = `https://${env.PUBLIC_SITE_DOMAIN || "localhost"}`;
  const slug = params.slug;

  let res: Response;
  try {
    res = await fetch(`${context.apiUrl}/api/feeds/tag/${encodeURIComponent(slug)}`, {
      signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
    });
  } catch {
    return documentUnavailable("This tag feed");
  }
  if (res.status === 404) {
    return new Response("Not found", { status: 404 });
  }
  // BACKLOG-0240 — a failed read is a 503, never an empty feed cached as if the tag had no
  // posts. A tag with no posts is still an honest empty 200 (the backend says so).
  if (!res.ok) return documentUnavailable("This tag feed");
  let data: FeedData;
  try {
    data = (await res.json()) as FeedData;
  } catch {
    return documentUnavailable("This tag feed");
  }

  const items = (data.items ?? []).map(toRssItem);
  const body = buildTagRss(slug, items, base);
  return new Response(body, {
    headers: {
      "content-type": "application/rss+xml; charset=utf-8",
      // Public, cacheable — a short window blunts repeat hits (Orly's DoS bound); the
      // internal on-page source stays live/uncached, this outbound one may cache.
      "cache-control": "public, max-age=300",
    },
  });
}
