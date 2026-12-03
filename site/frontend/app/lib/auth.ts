// Auth surface for the frontend (S2-AUTH-min).
//
// The frontend's job is narrow: render the login page, drive the form action
// against `POST /api/auth/login`, gate `/workbench*` and `/ops*` behind cookie
// presence, and offer a logout. The actual authority on "is this token valid"
// lives in the BACKEND (`templates/backend/core/auth.py`). The frontend never
// reads, parses, or signs the JWT — by design.
//
// Threat-model alignment:
//   - T-S1 (stolen JWT cookie) — cookie is HttpOnly, so JS can't touch it
//     even if XSS slips through. The Set-Cookie header from the backend
//     flows through the SvelteKit form action via `cookies.set(...)`.
//   - T-E1 (RBAC bypass) — the frontend gate is a UX nicety: redirects an
//     unauthenticated visitor to /login. Real enforcement is the backend's
//     `require_admin` dependency on every gated endpoint.
//   - T-S4 (CSRF) — SameSite=Strict on the cookie does the heavy lifting.
//     The form action posts same-origin to /login (the SvelteKit route),
//     which then makes the server-to-server fetch to the backend.
//
// Why a constants module instead of inlining: there are exactly two
// frontend touch points for the cookie name (the gate read in
// +layout.server.ts and the cookie write in the login form action) plus a
// future logout action. Centralizing prevents drift if AUTH-full ever
// renames the cookie. PQ-4 / Rule of Three doesn't apply at N=2 yet, but
// auth-related constants are a special case where consistency outranks
// "extract on third use" — Pete's `core/auth.py` keeps SESSION_COOKIE_NAME
// at module scope for the same reason.

/**
 * Name of the HttpOnly session cookie set by the backend on successful
 * `POST /api/auth/login`. Must match `SESSION_COOKIE_NAME` in
 * `templates/backend/core/auth.py`. If the backend ever renames it, this
 * constant changes too — and the change should land in the same PR.
 */
export const SESSION_COOKIE_NAME = 'tailor_session';

/**
 * URL prefixes that require an authenticated session. Anything matching
 * one of these (with optional sub-path) is gated by `+layout.server.ts`.
 *
 * Public routes are everything NOT matched here — `/`, `/[slug]`,
 * `/login`, `/llms.txt`, `/AGENTS.md`, etc. Per AC-AUTHmin.06, none of
 * those require auth.
 *
 * Why prefix-match and not regex: prefix is enough for AUTH-min's two
 * gated trees, and a regex would be a foot-gun (auth bypasses by way of
 * malformed URLs that pass the regex but fail SvelteKit's routing).
 * Prefix-match against the normalized pathname is unambiguous.
 */
export const GATED_PREFIXES = ['/workbench', '/ops'] as const;

/**
 * Returns true iff `pathname` is under a gated prefix. `pathname` is the
 * SvelteKit URL pathname (already normalized — leading slash, no query,
 * no fragment).
 *
 * Edge case to be deliberate about: a lookalike path that merely shares the
 * prefix's letters (e.g. `/workbench-tools`) must NOT match `/workbench`. We
 * require either an exact match or a `/`-delimited sub-path — the same
 * semantics as Express/Koa router prefix-matching.
 */
export function isGatedPath(pathname: string): boolean {
  // Lowercased (Orly's N1, v1.1.10): React Router matches routes case-insensitively, so
  // `/WORKBENCH` renders the Workbench; a case-sensitive check left it ungated here.
  const path = pathname.toLowerCase();
  for (const prefix of GATED_PREFIXES) {
    if (path === prefix) return true;
    if (path.startsWith(prefix + '/')) return true;
  }
  return false;
}

/**
 * Whether `/login`'s loader should bounce the visitor straight to `next` instead of
 * rendering the sign-in form. Extracted as pure logic (John found the bug live,
 * 2026-08-20/21) so the decision itself is unit-testable — the RACE that produces a
 * stale-but-present cookie (a sliding-session renewal racing a navigation's own auth
 * check, or a second login for the same account elsewhere) is a real-browser-only
 * timing condition and is NOT covered here; that part was proven live instead.
 *
 * `hasCookie` is the cheap, cookie-PRESENCE-only signal (`server.js`'s `context.authed`).
 * `meOk` is a REAL backend confirmation (a 200 from `/api/auth/me` with that cookie
 * forwarded). Bouncing on `hasCookie` alone — the bug — sends a visitor whose session
 * looks present but is actually stale (superseded jti) straight back to the exact tab
 * that will 401 and redirect here again: an infinite `/login` ⇄ `<tab>` loop, reproduced
 * live at 400-1000+ requests/sec until the tab was manually navigated away. Only a real
 * `meOk` confirmation may authorize the bounce.
 */
export function shouldBounceFromLogin(hasCookie: boolean, meOk: boolean): boolean {
  return hasCookie && meOk;
}
