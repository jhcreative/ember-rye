// The site-shaped schema.org nodes (BACKLOG-0500): WebSite, BreadcrumbList, and CollectionPage
// for a pillar and a tag hub. Plain objects or `serializeJsonLd` strings, the ADR-0041 posture:
// built here, escaped once by the one serializer.
//
// MADI'S RULE, which every function here keeps: structured data states only what the page
// shows. A WebSite names the site the header names; a BreadcrumbList is drawn only when the
// pillar sits in a menu on the page (the trail a reader can see: the home link, the pillar in
// the nav, the page's own h1); a CollectionPage wraps the list the page renders.

import { serializeJsonLd } from "./serialize";
import { siteOrigin } from "../site-url";

const CONTEXT = "https://schema.org";

function abs(path: string, origin: string | null): string {
  return origin ? `${origin}${path}` : path;
}

/** The site's WebSite node: its name (the header's wordmark) and its origin. Null without a
 *  name; no `url` without a domain, rather than a relative one that names no site. */
export function websiteJsonLd(
  siteName: string,
  siteDomain: string,
): Record<string, unknown> | null {
  const name = siteName.trim();
  if (!name) return null;
  const origin = siteOrigin(siteDomain);
  return {
    "@context": CONTEXT,
    "@type": "WebSite",
    name,
    ...(origin ? { url: `${origin}/` } : {}),
  };
}

export interface BreadcrumbInput {
  siteName: string;
  origin: string | null;
  /** The pillar: its slug, and its title AS A MENU SHOWS IT, or null when it is in no menu. */
  parent: { slug: string; title: string | null };
  child: { slug: string; title: string };
}

/** A child page's trail: Home, its pillar, itself. Null when the pillar is in no menu on the
 *  page, or a name is missing: a trail the reader cannot see is not one to state. */
export function breadcrumbJsonLd({
  siteName,
  origin,
  parent,
  child,
}: BreadcrumbInput): string | null {
  const home = siteName.trim();
  const section = (parent.title ?? "").trim();
  const page = child.title.trim();
  if (!home || !section || !page) return null;
  const pillarPath = `/${encodeURIComponent(parent.slug)}`;
  const trail = [
    { name: home, path: "/" },
    { name: section, path: pillarPath },
    { name: page, path: `${pillarPath}/${encodeURIComponent(child.slug)}` },
  ];
  return serializeJsonLd({
    "@context": CONTEXT,
    "@type": "BreadcrumbList",
    itemListElement: trail.map((t, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: t.name,
      item: abs(t.path, origin),
    })),
  });
}

export interface CollectionPageInput {
  name: string;
  url: string | null;
  description?: string | null;
  /** The h1 when it differs from the name (a Text Hero), as `webPageJsonLd` states it. */
  headline?: string | null;
  /** The ItemList the page already renders, WITHOUT its own `@context` (it nests here). */
  itemList: Record<string, unknown>;
}

/** A page that is a list of other pages: a pillar's cards, a tag hub. It takes the place of the
 *  plain WebPage node such a page would state, so the page is described once, as what it is. */
export function collectionPageJsonLd(
  input: CollectionPageInput,
): Record<string, unknown> {
  const description = (input.description ?? "").trim();
  const headline = (input.headline ?? "").trim();
  return {
    "@context": CONTEXT,
    "@type": "CollectionPage",
    name: input.name,
    ...(input.url ? { url: input.url } : {}),
    ...(description ? { description } : {}),
    ...(headline && headline !== input.name ? { headline } : {}),
    mainEntity: input.itemList,
  };
}

export interface TagHubPage {
  slug: string;
  title: string;
  url: string;
}

/** A tag hub as a CollectionPage of the pages it lists, in the order it lists them. The name
 *  is the hub's own h1. Null when the hub lists nothing (it then 404s anyway). */
export function tagHubJsonLd(
  tag: { name: string },
  pages: TagHubPage[],
  url: string | null,
  origin: string | null,
): string | null {
  if (pages.length === 0) return null;
  return serializeJsonLd(
    collectionPageJsonLd({
      name: `Tagged “${tag.name}”`,
      url,
      description: `Pages tagged ${tag.name}.`,
      itemList: {
        "@type": "ItemList",
        itemListOrder: "https://schema.org/ItemListOrderAscending",
        numberOfItems: pages.length,
        itemListElement: pages.map((p, i) => ({
          "@type": "ListItem",
          position: i + 1,
          url: abs(p.url, origin),
          name: p.title,
        })),
      },
    }),
  );
}
