/**
 * POST that always settles: returns the Response, or null on ANY failure —
 * rejection, non-2xx transport error, or the request hanging past `timeoutMs`.
 *
 * Extracted from SessionTimeout's renew/logout calls because the *bound* is the
 * behaviour worth pinning, and it is the behaviour that was missing.
 *
 * WHAT THIS DEFENDS AGAINST. Both callers latch a flag before awaiting — `logout`
 * sets `disposed`, `renew` sets `renewing` — so each runs at most once per cycle and
 * nothing retries them. With an unbounded fetch, a request that never settles (a
 * saturated host, a stalled connection) leaves that flag latched forever:
 *   · logout  → an EXPIRED admin session sits on screen indefinitely, never redirected
 *   · renew   → every later interaction is a no-op, so an ACTIVE admin is logged out
 * A *rejected* fetch was always handled. A *hanging* one was not, and hanging is
 * precisely what happens under the load where it matters. AbortSignal.timeout turns
 * the hang into a rejection, which the caller already knows how to handle.
 *
 * Not an access control — the server-side cookie exp remains the authority. This is
 * the client reliably getting out of the way.
 */
export async function bestEffortPost(
  url: string,
  timeoutMs = 5_000,
): Promise<Response | null> {
  try {
    return await fetch(url, { method: "POST", signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    return null;
  }
}
