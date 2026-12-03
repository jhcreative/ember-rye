import type { Route } from "./+types/rss.blog";
import { parseEnv } from "../lib/env.server";
import { PAGE_FETCH_TIMEOUT_MS } from "../lib/fetch-bounds";
import { documentUnavailable } from "../lib/public-documents.server";
import { buildRss, type RssChannel, type RssFeedItem } from "../lib/rss-feed";
import { fetchWordmark } from "../lib/site-name.server";

// Whole-blog outbound feed (BLOG-08, ADR-0034) — the RSS 2.0 feed of EVERY published post
// under the /blog pillar, newest-first. A resource route (loader only), the site-wide sibling
// of /rss/tag/:slug: it reads the merged records from the same-origin backend
// (context.apiUrl — never a caller URL, matching the SSRF posture), maps the open field-maps
// onto the RSS item shape, and hands them to the pure buildRss() serializer (rss-feed.ts,
// unit-tested). RSS 2.0 (not Atom) to reuse that one tested serializer/escaping path, match the
// per-tag feed + the application/rss+xml alternate link, and keep DropInBlog subscribers whole.

type FeedRecord = Record<string, unknown>;
interface FeedData {
  name: string;
  status: string;
  items: FeedRecord[];
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

// Map an open backend record onto the RSS item shape. A post record's `link` is site-relative
// (`/blog/{slug}`) — resolve it to an ABSOLUTE permalink against the site origin so the feed
// item link + guid are stable, dereferenceable URLs (a feed reader needs absolutes).
function toRssItem(base: string, rec: FeedRecord): RssFeedItem {
  const rel = str(rec.link);
  const link = rel ? `${base}${rel}` : "";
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

// The site's display name for the channel is the COMBINED wordmark — `lib/site-name`'s
// fetchWordmark, which is this function's former body plus the subtitle half (ADR-0069).
// A feed that announced itself as "Bloom" while the site called itself "Bloom Integrated
// Health" is how a reader's subscription list ends up naming a different organisation.
// Best-effort is unchanged: any site-settings failure degrades to the env name, never a
// crash — the channel title is chrome, not load-bearing.

export async function loader({ context }: Route.LoaderArgs) {
  const env = parseEnv();
  const base = `https://${env.PUBLIC_SITE_DOMAIN || "localhost"}`;

  let res: Response;
  try {
    res = await fetch(`${context.apiUrl}/api/modules/blog/feed`, {
      signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
    });
  } catch {
    return documentUnavailable("The blog feed");
  }
  // A non-blog instance has no such endpoint (the module router isn't mounted) → honest 404:
  // this site has no blog feed, so we do NOT emit an empty document pretending one exists.
  if (res.status === 404) {
    return new Response("Not found", { status: 404 });
  }
  // BACKLOG-0240 (AC-08.05 re-read against 0236's rule): "honest empty" means a blog that HAS
  // no posts, which the backend says with a 200 and zero items. A failed read is not that: an
  // empty feed cached for five minutes tells every reader the posts are gone. It is a 503.
  if (!res.ok) return documentUnavailable("The blog feed");
  let data: FeedData;
  try {
    data = (await res.json()) as FeedData;
  } catch {
    return documentUnavailable("The blog feed");
  }

  // Channel identity from site settings: the editable Site Title titles the feed; the
  // description is site-scoped. Falls back to PUBLIC_SITE_NAME (the "one source" resolution).
  const siteName = (await fetchWordmark(context.apiUrl, env.PUBLIC_SITE_NAME)) || "Blog";
  const channel: RssChannel = {
    title: siteName,
    link: `${base}/blog`,
    description: `Latest posts from ${siteName}`,
  };

  const items = (data.items ?? []).map((rec) => toRssItem(base, rec));
  const body = buildRss(channel, items);
  return new Response(body, {
    headers: {
      "content-type": "application/rss+xml; charset=utf-8",
      // Public, cacheable — a short window blunts repeat hits (Orly's DoS bound); the internal
      // on-page source stays live/uncached, this outbound one may cache (matches /rss/tag).
      "cache-control": "public, max-age=300",
    },
  });
}
