import type { Route } from "./+types/robots";
import { parseEnv } from "../lib/env.server";
import { CHROME_FETCH_TIMEOUT_MS } from "../lib/fetch-bounds";

// AEO artifact (behavior-contract C-8). Allows everything; points crawlers at
// the sitemap. Domain comes from env (no scaffold token in source).
//
// BLOG-08 / AC-08.04 — when the Blog module is installed, append a comment pointing at the
// whole-blog feed (/rss/blog). robots.txt has no standard feed directive, so it is a clearly
// marked comment (agents/humans read it; crawlers ignore it) — never a non-standard directive
// that could misparse. Data-driven + honest: a non-blog instance (endpoint 404s) emits no such
// line, and any API hiccup degrades to the plain robots.txt (best-effort, never a 500).
//
// BACKLOG-0240 — a DEGRADED robots.txt is never cached as if complete. It stays a 200 (Google
// reads a 5xx robots.txt as "disallow everything", which is worse than one missing comment), but
// when the blog read failed it goes out `no-store`. A 404 is not a failure: it means no blog.
export async function loader({ context }: Route.LoaderArgs) {
  const env = parseEnv();
  const domain = env.PUBLIC_SITE_DOMAIN || "localhost";

  let blogFeedComment = "";
  let degraded = false;
  try {
    const res = await fetch(`${context.apiUrl}/api/modules/blog/feed`, {
      signal: AbortSignal.timeout(CHROME_FETCH_TIMEOUT_MS),
    });
    if (res.ok) {
      blogFeedComment = `\n# Blog feed (RSS): https://${domain}/rss/blog\n`;
    } else if (res.status !== 404) {
      degraded = true;
    }
  } catch {
    // omit the comment rather than fail the artifact, and let nothing cache the result
    degraded = true;
  }

  const body =
    `User-agent: *\nAllow: /\n${blogFeedComment}\nSitemap: https://${domain}/sitemap.xml\n`;
  return new Response(body, {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": degraded ? "no-store" : "public, max-age=3600",
    },
  });
}
