// The page that features a film (BACKLOG-0447 AC-5; John 2026-10-21: "yes AC-5 approved").
//
// A film may name the published page built around it (a blog post that opens with the film, its
// words and its context: the "watch page"). The film stores that page's ADDRESS (`about`, or
// `blog/a-post` for a child), never a URL; the edge bounds the shape (schemas/video_block.py).
// This module is the one place an address becomes a link: it is looked up among the site's
// PUBLISHED pages (GET /api/pages as an anonymous visitor answers it), and only a match resolves.
// A draft, a deleted page or a renamed one resolves to null, and every caller then renders nothing
// for it (honest-empty, PQ-5): no "Watch & read" link and no VideoObject `url`. The Workbench uses
// the same list to offer the choices and to say, in red, when a stored address no longer resolves.
//
// SAFETY: the href is built here, same-origin, from the page row's own slugs (`/` + the address,
// or `/` for the home), never from the stored string; every emitter still escapes it.

import { escapeHtml as esc } from "./html-escape";

export type FeaturedPage = { path: string; href: string; title: string };
export type FeaturedResolver = (path: string | null | undefined) => FeaturedPage | null;

/** Resolves nothing: a caller with no page list links nothing. */
export const NO_FEATURED: FeaturedResolver = () => null;

/** The public page list's rows → the pages a film may feature in, in the list's order. Rows that
 *  are not the expected shape are skipped, never a crash. */
export function featuredPages(rows: unknown): FeaturedPage[] {
  if (!Array.isArray(rows)) return [];
  const out: FeaturedPage[] = [];
  for (const row of rows) {
    if (row === null || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    if (typeof r.slug !== "string" || typeof r.title !== "string") continue;
    const parent = typeof r.parent_slug === "string" ? r.parent_slug : null;
    const path = parent ? `${parent}/${r.slug}` : r.slug;
    out.push({ path, href: r.is_home === true ? "/" : `/${path}`, title: r.title });
  }
  return out;
}

/** A lookup over those pages: an address → its page, or null. */
export function featuredResolver(pages: readonly FeaturedPage[]): FeaturedResolver {
  const byPath = new Map(pages.map((p) => [p.path, p]));
  return (path) => byPath.get((path ?? "").trim()) ?? null;
}

/** BACKLOG-0447 AC-5 — "Watch & read": the published page that features the film, in the frame
 *  beside the play button (a sibling of it: a link inside a button is invalid), named by the page
 *  so five frames' links are five names. Nothing when the film names no page, or one that no longer
 *  resolves to a published page (honest-empty). A gallery film and the single player emit it alike. */
export function watchLink(featuredIn: string | null | undefined, featured: FeaturedResolver): string {
  const page = featured(featuredIn);
  return page
    ? `<a class="tlr-video-watch" href="${esc(page.href)}" aria-label="Watch &amp; read: ${esc(page.title)}">` +
        `Watch &amp; read</a>`
    : "";
}

/** Whether any film in a page's blocks names a page, so the render reads the page list only then. */
export function namesFeaturedPage(blocks: readonly unknown[]): boolean {
  const names = (f: unknown) => typeof (f as { featured_in?: unknown })?.featured_in === "string";
  return blocks.some((b) => {
    const block = b as { type?: unknown; items?: unknown };
    if (block?.type === "video") return names(block);
    return block?.type === "video_gallery" && Array.isArray(block.items) && block.items.some(names);
  });
}
