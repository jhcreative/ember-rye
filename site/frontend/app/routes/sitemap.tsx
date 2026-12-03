import type { Route } from "./+types/sitemap";
import { parseEnv } from "../lib/env.server";
import { PAGE_FETCH_TIMEOUT_MS } from "../lib/fetch-bounds";
import { documentUnavailable } from "../lib/public-documents.server";
import { featuredPages, featuredResolver } from "../lib/featured-page";
import { escapeHtml } from "../lib/html-escape";
import { pageVideoObjects, type VideoObjectNode } from "../lib/video-jsonld";

// BACKLOG-0447 AC-4 — the VIDEO SITEMAP. Each published page with complete films carries one
// <video:video> per film (Google's sitemap-video 1.1), built from `pageVideoObjects`: the same
// blocks, through the same `videoObject`, as the page's own JSON-LD, so the two cannot disagree
// (one source, as BACKLOG-0396). The films come from GET /api/videos, one read for the whole site
// (no fetch per page). It is read beside the page list and held to the same rule: unreachable or
// malformed is the honest 503, never a sitemap that silently lost its films for an hour.
// Every value is XML-escaped (`escapeHtml`'s five characters are XML's five as well).
const VIDEO_NS = "http://www.google.com/schemas/sitemap-video/1.1";

const videoNode = (v: VideoObjectNode): string =>
  `<video:video>` +
  `<video:thumbnail_loc>${escapeHtml(v.thumbnailUrl)}</video:thumbnail_loc>` +
  `<video:title>${escapeHtml(v.name)}</video:title>` +
  `<video:description>${escapeHtml(v.description)}</video:description>` +
  `<video:player_loc>${escapeHtml(v.embedUrl)}</video:player_loc>` +
  `<video:publication_date>${escapeHtml(v.uploadDate)}</video:publication_date>` +
  `</video:video>`;

/** The film rows by the address the sitemap prints ("" for the home), or null when unreadable. */
function filmsByPath(data: unknown): Map<string, unknown[]> | null {
  if (!Array.isArray(data)) return null;
  const out = new Map<string, unknown[]>();
  for (const row of data) {
    if (row === null || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    if (typeof r.slug !== "string" || !Array.isArray(r.blocks)) continue;
    const path = r.is_home === true ? "" : typeof r.parent_slug === "string" ? `${r.parent_slug}/${r.slug}` : r.slug;
    out.set(path, r.blocks);
  }
  return out;
}

// AEO artifact (behavior-contract C-8). Built from the live page set. BACKLOG-0240: if
// /api/pages cannot be read, the answer is an honest 503 (no-store), never a home-only
// sitemap cached for an hour as if it were the whole site.
export async function loader({ context }: Route.LoaderArgs) {
  const env = parseEnv();
  const base = `https://${env.PUBLIC_SITE_DOMAIN || "localhost"}`;

  // Paths relative to base, WITHOUT a leading slash. Top-level pages emit
  // "{slug}"; children emit "{parent_slug}/{slug}" — their hierarchical URL
  // (UPM-03 AC-UPM03.07, refines C-8). Home is rendered as "/" separately.
  // AC-BLOG04.08 — each URL carries <lastmod> from the page's updated_at (the
  // freshness signal). /api/pages is the PUBLIC list → already published-only, so a
  // draft post is absent here (AC-BLOG02.07); posts appear as /blog/{slug} children.
  const entries: { path: string; lastmod: string | null }[] = [];
  // BACKLOG-0224 — the home is emitted separately (as "/"), so it used to be the one URL with
  // no <lastmod> (66 of 67 on rockstarblends.com carried one). Its freshness is the home page's
  // own updated_at, read from the same row. Never the request time: a lastmod that changes on
  // every fetch tells a crawler nothing (PQ-5). No home row (or an unreachable API) → none.
  let homeLastmod: string | null = null;
  let data: unknown;
  let films: Map<string, unknown[]> | null;
  try {
    const read = async (path: string): Promise<unknown> => {
      const res = await fetch(`${context.apiUrl}${path}`, { signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`${path} ${res.status}`);
      return res.json();
    };
    const [pages, videos] = await Promise.all([read("/api/pages"), read("/api/videos")]);
    data = pages;
    films = filmsByPath(videos);
  } catch {
    return documentUnavailable("The sitemap");
  }
  if (!Array.isArray(data) || films === null) return documentUnavailable("The sitemap");
  // AC-5's url is not a sitemap field; the resolver is passed so the nodes are the JSON-LD's own.
  const featured = featuredResolver(featuredPages(data));
  for (const row of data) {
    if (
      row === null ||
      typeof row !== "object" ||
      !("slug" in row) ||
      !("is_home" in row) ||
      typeof row.slug !== "string"
    ) {
      continue;
    }
    // ISO-8601 timestamp → the YYYY-MM-DD date sitemaps expect for <lastmod>.
    const updatedAt =
      "updated_at" in row && typeof row.updated_at === "string"
        ? row.updated_at.slice(0, 10)
        : null;
    if (row.is_home === true) {
      homeLastmod = updatedAt;
    } else if (row.is_home === false) {
      const parentSlug =
        "parent_slug" in row && typeof row.parent_slug === "string" ? row.parent_slug : null;
      entries.push({
        path: parentSlug ? `${parentSlug}/${row.slug}` : row.slug,
        lastmod: updatedAt,
      });
    }
  }

  const urlNode = (loc: string, lastmod: string | null, path: string): string => {
    const videos = pageVideoObjects(films.get(path), base, featured).map(videoNode).join("");
    return lastmod
      ? `  <url><loc>${loc}</loc><lastmod>${lastmod}</lastmod>${videos}</url>`
      : `  <url><loc>${loc}</loc>${videos}</url>`;
  };
  const urls = [
    urlNode(`${base}/`, homeLastmod, ""),
    ...entries.map((e) => urlNode(`${base}/${e.path}`, e.lastmod, e.path)),
  ].join("\n");
  const body = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:video="${VIDEO_NS}">\n${urls}\n</urlset>\n`;

  return new Response(body, {
    headers: {
      "content-type": "application/xml; charset=utf-8",
      "cache-control": "public, max-age=3600",
    },
  });
}
