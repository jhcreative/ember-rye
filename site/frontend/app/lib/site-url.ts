// The site's public origin — the ONE builder for every absolute URL core puts in a head tag or
// in JSON-LD (the canonical, og:url, og:image, and every structured-data url/contentUrl).
//
// BACKLOG-0208 — the JSON-LD builders used to take their origin from the incoming request.
// Behind Caddy that request is plain `http://` on the internal hop, so production shipped
// `"url":"http://rockstarblends.com/shop/…"` in the shop/blog ItemLists and the event-post
// ImageGallery while the canonical beside them said https. The request describes how the page
// was REACHED; the site's public address is configuration (PUBLIC_SITE_DOMAIN), and only the
// configuration is true for every reader.
//
// Unset domain (a dev or preview render) → null, and callers fall back to the same-origin
// relative path. Claiming an absolute URL the site does not have would be worse than a
// relative one (the same posture social-meta.ts already took for the canonical).
//
// Modules keep their own copy (`absoluteUrl` in modules/blog and modules/ecom) because a module
// imports nothing from core; they already read the same domain and agree with this.

/** `https://{domain}` for a bare host (a scheme or trailing slash is tolerated), or null. */
export function siteOrigin(domain: string | null | undefined): string | null {
  const host = (domain ?? "")
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "");
  return host ? `https://${host}` : null;
}

/** The absolute public URL of a site path, or null when the domain is unset. */
export function siteUrl(
  domain: string | null | undefined,
  path: string,
): string | null {
  const origin = siteOrigin(domain);
  if (!origin) return null;
  return `${origin}${path.startsWith("/") ? path : `/${path}`}`;
}

/**
 * A page path in its one canonical spelling: no trailing slash, except the root itself.
 *
 * BACKLOG-0222 — `/about/` answered 200 with a canonical to `/about/`, so every page existed at
 * two indexable URLs. The edge 301s the slashed form (Caddyfile.template); this is the belt, so
 * a page reached any other way (a dev render, a proxy that is not ours) still names the one URL.
 */
export function canonicalPath(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  return trimmed === "" ? "/" : trimmed;
}
