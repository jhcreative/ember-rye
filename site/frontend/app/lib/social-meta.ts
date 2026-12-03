// Canonical link + Open Graph + Twitter Card meta descriptors, shared across every
// page-rendering route (home.tsx, page.tsx, page.child.tsx) so the three don't drift
// the way home.tsx's description tag drifted from page.tsx's (BACKLOG-0103).
//
// BACKLOG-0104 / BACKLOG-0105 — neither canonical nor OG/Twitter existed anywhere in the
// tree before this. `og:image`'s crop aspect was already reserved and documented for this
// exact purpose (`media-url.ts`'s `CROP_ASPECT` comment: "og:image previews, hero mobile
// crop") and simply never had a caller — the image plumbing was ready, the meta tag wasn't.

import { croppedSrc, CROP_ASPECT } from "./media-url";
import { canonicalPath, siteUrl } from "./site-url";
import type { MetaDescriptor } from "react-router";

/** BACKLOG-0206 — the three Open Graph types a Tailor page can honestly be. */
export type OgType = "website" | "article" | "product";

// Same minimal shape `page-title.ts` uses to read the root match — React Router types
// `matches` as possibly-undefined elements, and the two files intentionally don't share a
// richer type: each reads only the one or two root fields it needs.
type RouteMatch = { readonly id: string; readonly data: unknown };

function rootDataFrom(matches: readonly (RouteMatch | undefined)[]) {
  const root = matches.find((m): m is RouteMatch => m?.id === "root");
  return root?.data as
    | { siteName?: string; siteDomain?: string; siteShareImage?: string | null }
    | undefined;
}

interface SocialMetaInput {
  matches: readonly (RouteMatch | undefined)[];
  pathname: string;
  title: string | null | undefined;
  /** BACKLOG-0226 — the page's own share title; og:title + twitter:title when set, else `title`. */
  shareTitle?: string | null;
  metaDescription: string | null | undefined;
  heroMediaId?: string | null;
  heroFocalX?: number | null;
  heroFocalY?: number | null;
  /** BACKLOG-0206 — the page's EFFECTIVE cover (ALBUM-02: thumbnail → hero → first gallery
   *  image → first image block), the second rung of the og:image fallback. */
  coverMediaId?: string | null;
  coverFocalX?: number | null;
  coverFocalY?: number | null;
  /** BACKLOG-0227 — the description of the page's own shared picture (library alt → placement
   *  alt); null → the title. Unused when the image is the site's share image. */
  shareImageAlt?: string | null;
  /** BACKLOG-0206 — from the page's own structured data (`ogTypeFromJsonLd`); default website. */
  ogType?: OgType | null;
  /** BACKLOG-0199 — the page's own content emits the canonical (a module mount whose query is
   *  the content). Core's path-only canonical would contradict it. OG/Twitter still emit. */
  omitCanonical?: boolean;
}

/**
 * Canonical link + Open Graph + Twitter Card descriptors for one page. Spread the result
 * into a route's `meta()` return array alongside its own `title`/`description` entries.
 *
 * BACKLOG-0206 — og:image falls back in a stated order: the hero → the page's effective cover →
 * the site's share image (the root loader's `siteShareImage`). Before, it read the hero alone,
 * so 14 of 67 rockstarblends.com URLs shared with no picture — every product among them,
 * although each had a cover in its own Product JSON-LD. Nothing is invented at any rung: a
 * page and a site with no image still emit none.
 *
 * Degrades honestly (PQ-5) rather than emitting partial/wrong claims: no `PUBLIC_SITE_DOMAIN`
 * → no canonical, no `og:url`, no `og:image` (all three need an absolute URL — a relative
 * `og:image` is silently ignored by every real consumer, so omitting is more honest than
 * emitting one). No description anywhere (neither authored nor a title to fall back to) →
 * no OG/Twitter block at all, matching the same "never empty" discipline `page.tsx`'s
 * description tag already follows.
 */
export function socialMeta({
  matches,
  pathname,
  title,
  shareTitle,
  metaDescription,
  heroMediaId,
  heroFocalX,
  heroFocalY,
  coverMediaId,
  coverFocalX,
  coverFocalY,
  shareImageAlt,
  ogType,
  omitCanonical,
}: SocialMetaInput): MetaDescriptor[] {
  const root = rootDataFrom(matches);
  const siteName = root?.siteName ?? "";
  const siteDomain = root?.siteDomain ?? "";
  const description = metaDescription || title || "";
  const cardTitle = shareTitle || title || siteName;
  // Path only, never the query string — this site has nothing on a public route worth
  // canonicalizing differently by `?`, and blindly keeping `search` risks canonicalizing
  // TWO different pages onto each other the moment one gains a real query param later.
  // One spelling per page (BACKLOG-0222): `/about/` names `/about`, never itself.
  const url = siteUrl(siteDomain, canonicalPath(pathname));
  const image = shareImage(siteDomain, root?.siteShareImage ?? null, [
    { id: heroMediaId, x: heroFocalX, y: heroFocalY },
    { id: coverMediaId, x: coverFocalX, y: coverFocalY },
  ]);
  // BACKLOG-0227 — a page's own picture is described: its library alt, else the alt written
  // where it is placed, else the title (never invented). The site-wide share image has no
  // description on record, so it gets none rather than a page's words about a different picture.
  const fromPage = Boolean(heroMediaId || coverMediaId);
  const imageAlt = image && fromPage ? shareImageAlt?.trim() || title || siteName : null;

  const descriptors: MetaDescriptor[] = [];
  if (url && !omitCanonical) {
    descriptors.push({ tagName: "link", rel: "canonical", href: url });
  }
  if (description) {
    descriptors.push({ property: "og:type", content: ogType ?? "website" });
    descriptors.push({ property: "og:title", content: cardTitle });
    descriptors.push({ property: "og:description", content: description });
    if (url) descriptors.push({ property: "og:url", content: url });
    if (image) descriptors.push({ property: "og:image", content: image });
    if (imageAlt) descriptors.push({ property: "og:image:alt", content: imageAlt });
    descriptors.push({
      name: "twitter:card",
      content: image ? "summary_large_image" : "summary",
    });
    descriptors.push({ name: "twitter:title", content: cardTitle });
    descriptors.push({ name: "twitter:description", content: description });
    if (imageAlt) descriptors.push({ name: "twitter:image:alt", content: imageAlt });
  }
  return descriptors;
}

/** The first rung that has a picture: each page image in order (the same 900px crop the hero
 *  used), then the site's share image as served. Null when there is no domain (a relative
 *  og:image is ignored by every consumer) or no rung has one. */
function shareImage(
  siteDomain: string,
  siteShareImage: string | null,
  rungs: { id?: string | null; x?: number | null; y?: number | null }[],
): string | null {
  for (const r of rungs) {
    if (r.id) {
      return siteUrl(siteDomain, croppedSrc(r.id, 900, r.x, r.y, CROP_ASPECT));
    }
  }
  if (!siteShareImage) return null;
  if (/^https:\/\//i.test(siteShareImage)) return siteShareImage;
  return siteShareImage.startsWith("/")
    ? siteUrl(siteDomain, siteShareImage)
    : null;
}

/**
 * BACKLOG-0206 — the page's Open Graph type, read off the structured data the page already
 * emits, so the two can never disagree: a `Product` node → `product`, a `BlogPosting` /
 * `Article` / `NewsArticle` → `article`, anything else → `website`. Core names no module
 * (ADR-0029): the ecom module's Product and the blog module's BlogPosting are what make a
 * page a product or an article. Only a node's top-level `@type` counts — an ItemList of
 * articles on an index is still a website.
 */
export function ogTypeFromJsonLd(ld: readonly string[]): OgType {
  let type: OgType = "website";
  for (const raw of ld) {
    let node: unknown;
    try {
      node = JSON.parse(raw);
    } catch {
      continue;
    }
    const t = (node as { "@type"?: unknown } | null)?.["@type"];
    const types = Array.isArray(t) ? t : [t];
    if (types.includes("Product")) return "product";
    if (
      types.includes("BlogPosting") ||
      types.includes("Article") ||
      types.includes("NewsArticle")
    ) {
      type = "article";
    }
  }
  return type;
}

/**
 * BACKLOG-0206 — the site-wide rung of the og:image fallback, from the icon set the Site tab
 * already holds (ICON-01): the header mark when it is a raster (a share card cannot show an
 * SVG), else the 180×180 PNG the backend derives from any mark. Null when the site has no
 * icon — then a page with no picture of its own shares with none, rather than with an image
 * the site never chose. A dedicated "default share image" setting is the better source and is
 * a follow-up; this rung uses only what an operator already uploaded.
 */
export function siteShareImageOf(
  icons:
    | {
        icon_mark?: string | null;
        icon_mark_mime?: string | null;
        apple_touch_png?: string | null;
      }
    | null
    | undefined,
): string | null {
  if (!icons) return null;
  const mime = (icons.icon_mark_mime ?? "").toLowerCase();
  if (icons.icon_mark && /^image\/(png|jpeg|webp)$/.test(mime)) {
    return icons.icon_mark;
  }
  return icons.apple_touch_png || null;
}
