/**
 * The honest failure for a public machine-read document (BACKLOG-0240): sitemap.xml, the RSS
 * feeds. Same rule as the AEO artifacts (BACKLOG-0236 AC-3).
 *
 * WHAT IT DEFENDS AGAINST. When the backend read behind one of these documents failed, the
 * route used to answer 200 with a smaller document: a home-only sitemap, an empty feed, and a
 * `public, max-age` header that told every cache and crawler the smaller document WAS the
 * site. A crawler that trusts a home-only sitemap drops the other URLs; a feed reader that
 * trusts an empty feed marks the items gone. A 503 with `no-store` and `Retry-After` says the
 * true thing, "try again shortly", and nothing keeps it.
 *
 * robots.txt is deliberately NOT served this way. Google treats a 5xx robots.txt as
 * "disallow everything" until it recovers, which is worse than the missing comment line.
 * robots.tsx keeps its body and only drops the cache header on a failed read.
 */
export function documentUnavailable(what: string): Response {
  return new Response(
    `${what} is temporarily unavailable. Try again shortly.\n`,
    {
      status: 503,
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
        "retry-after": "60",
      },
    },
  );
}
