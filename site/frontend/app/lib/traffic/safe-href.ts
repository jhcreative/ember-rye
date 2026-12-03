// Orly O-8 / M-5: request paths and referrers in the Traffic Ledger are ATTACKER-WRITTEN (a
// scanner chooses the path it asks for). A path becomes a link only when it resolves to this
// site's own origin; everything else renders as text. `//evil.example/x` is protocol-relative
// and `javascript:` is a scheme, and both look like paths to a careless `href={path}`.
//
// Built in S3 with Jen's hostile-strings test; the 404 ledger and the crawl matrix (S4) are
// its callers.

export function internalHref(path: string, origin: string): string | null {
  if (!path.startsWith("/") || path.startsWith("//") || path.startsWith("/\\")) return null;
  try {
    const url = new URL(path, origin);
    return url.origin === origin ? `${url.pathname}${url.search}` : null;
  } catch {
    return null;
  }
}
