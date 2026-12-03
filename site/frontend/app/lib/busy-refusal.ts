// A 429 is not always the person's fault (Cesar's R2, 2026-12-01; PQ-5).
//
// The backend sends RATE_LIMITED for two different things. The per-person limiters (login, reset,
// export) answer with their window in `Retry-After` (60 s or more) or with none: that person, or
// their address, tried too often. The bcrypt pool (BACKLOG-0529) answers `Retry-After: 1` when
// its queue is full: the SITE is busy, and a first sign-in with the right password meets it while
// a flood from other addresses lasts. Telling that person they made too many attempts is the
// shape John corrected on 2026-08-13 (a throttle reported as the person's fault).
//
// The header is the signal because it is the one honest fact both refusals already carry, so no
// new error code and no contract change (PP-3). Only delta-seconds count: an HTTP-date, or a
// missing or malformed header, keeps the per-person wording, which is the older and safer text.

/** At or under this many seconds, a 429 is the site's load, not the person's attempts. */
export const BUSY_RETRY_AFTER_MAX_SECONDS = 5;

/** True when a 429's `Retry-After` says the site is busy (the bcrypt pool sends 1). */
export function isSiteBusy(response: Pick<Response, "headers">): boolean {
  const retryAfter = response.headers.get("Retry-After")?.trim() ?? "";
  if (!/^\d+$/.test(retryAfter)) return false;
  return Number(retryAfter) <= BUSY_RETRY_AFTER_MAX_SECONDS;
}
