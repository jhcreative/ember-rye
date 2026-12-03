// Compose a page <title> as "Page Title • Site Title" (John, 2026-06-29).
//
// The site title is the editable `site_settings.site_title`, re-sourced into the root
// loader's `siteName` (which falls back to PUBLIC_SITE_NAME when unset). Every route's
// `meta()` reads it from the ROOT match so the whole site composes its title the same
// way — change the name in one place (the Site tab) and every tab/title updates.
//
// With no page title (the site root), the title is just the site title.
//
// BACKLOG-0270 (John, 2026-09-30) — THE TAIL CAN BE SHORTER THAN THE NAME. Since ADR-0069 the
// name is title + subtitle, sized for the header's two-line lockup: "Rockstar" over "Topical
// Botanical Blends". On the end of every <title> that is 35 characters, and a search result
// truncates before the page's own words finish. Without a separate field the only fix was to
// shorten the lockup — a brand mark forced to double as an SEO title. So the root loader also
// carries `titleSuffix`, and when it is set it replaces the name HERE and nowhere else: the
// wordmark, the Organization JSON-LD, the footers, the feeds and og:title's fallback all keep
// `siteName`. Unset or blank → the tail is `siteName`, byte for byte what it was.

import { titleTail, type TitleTailData } from "./site-name";

// Re-exported so a route composing a title has one import; the resolution lives in site-name.
export { titleTail };

const SEP = " • ";

// React Router types the `matches` array with possibly-undefined elements, so the
// element type is `RouteMatch | undefined`.
type RouteMatch = { readonly id: string; readonly data: unknown };

function rootDataFrom(matches: readonly (RouteMatch | undefined)[]): TitleTailData | undefined {
  const root = matches.find((m): m is RouteMatch => m?.id === "root");
  return root?.data as TitleTailData | undefined;
}

export function pageTitle(
  title: string | null | undefined,
  matches: readonly (RouteMatch | undefined)[],
): string {
  const site = titleTail(rootDataFrom(matches));
  const page = (title ?? "").trim();
  return page ? `${page}${SEP}${site}` : site;
}
