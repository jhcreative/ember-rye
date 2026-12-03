// URL helpers for the Ecom module — core-free (zero core imports) so the JSON-LD node
// builder that uses them unit-tests standalone (the Blog blog-index.ts posture). A sellable
// is a child page of the storefront pillar, so its public URL is /{pillar}/{sellable}.

/** Absolute URL from the bare site domain + a path. Empty domain → same-origin relative. */
export function absoluteUrl(siteDomain: string, path: string): string {
  const p = path.startsWith("/") ? path : `/${path}`;
  return siteDomain ? `https://${siteDomain}${p}` : p;
}

/** A sellable page's public path: /{pillar}/{sellable} (the storefront pillar is 'shop'). */
export function sellablePath(pillarSlug: string, sellableSlug: string): string {
  return `/${pillarSlug}/${sellableSlug}`;
}

// ── The storefront's window (BACKLOG-0448) ───────────────────────────────────────────────

/** Page N of the storefront: `/shop` for page 1, `/shop?page=N` after. */
export function shopPageHref(pillarSlug: string, page: number): string {
  return page > 1 ? `/${pillarSlug}?page=${page}` : `/${pillarSlug}`;
}

/** A 1-based page from the URL, inside [1, pageCount]; a bad or absent value is page 1. The
 *  server clamps the same way, so the window and the counter agree. */
export function shopCurrentPage(raw: string | null, pageCount: number): number {
  const n = parseInt(String(raw ?? ""), 10);
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(n, Math.max(1, pageCount));
}

/** The storefront's head links: each page canonical to itself (page 2 is its own page, not a
 *  copy of page 1), with rel prev/next where there is a neighbour. The shop `ownsCanonical`, so
 *  core emits none: this is the only one. */
export function shopIndexHead(args: {
  pillarSlug: string;
  siteDomain: string;
  currentPage: number;
  pageCount: number;
}): { canonicalUrl: string; prevUrl: string | null; nextUrl: string | null } {
  const { pillarSlug, siteDomain, currentPage, pageCount } = args;
  const at = (n: number) => absoluteUrl(siteDomain, shopPageHref(pillarSlug, n));
  return {
    canonicalUrl: at(currentPage),
    prevUrl: currentPage > 1 ? at(currentPage - 1) : null,
    nextUrl: currentPage < pageCount ? at(currentPage + 1) : null,
  };
}
