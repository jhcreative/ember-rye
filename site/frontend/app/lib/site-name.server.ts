import { CHROME_FETCH_TIMEOUT_MS } from "./fetch-bounds";
import { wordmarkFrom, type SiteNameSettings } from "./site-name";

/**
 * Read the wordmark from the API for a surface that holds no settings of its own.
 *
 * Best-effort by design: an unreachable, slow or non-OK API degrades to the env name rather
 * than failing the response. Every caller here is public chrome — a feed channel title, an AEO
 * artifact — where a slightly stale name is strictly better than a 500.
 *
 * WHY THIS FILE IS `.server.ts` (BACKLOG-0257). It lived in `site-name.ts`, which root.tsx also
 * imports for `joinWordmark`, so the fetch-timeout rule (scoped to `*.server.ts` and routes)
 * never saw it, and it had no bound: a backend that accepted and never answered held
 * `/rss/blog` for undici's default (minutes). The name is a read that DEGRADES, so it gets
 * CHROME_FETCH_TIMEOUT_MS, and the suffix keeps it inside the rule and out of the browser bundle.
 */
export async function fetchWordmark(apiUrl: string, envName: string): Promise<string> {
  try {
    const res = await fetch(`${apiUrl}/api/site-settings`, {
      signal: AbortSignal.timeout(CHROME_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return envName;
    return wordmarkFrom((await res.json()) as SiteNameSettings, envName);
  } catch {
    return envName;
  }
}
