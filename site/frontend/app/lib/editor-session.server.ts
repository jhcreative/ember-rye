import { redirect } from "react-router";

import { PAGE_FETCH_TIMEOUT_MS } from "./fetch-bounds";

// Moved verbatim out of routes/workbench.$slug.tsx (BACKLOG-0456 paid the source-length
// ratchet, BACKLOG-0233, with it); behaviour unchanged. The editor's loader and action call it.
//
// A dead session on ANY editor-surface request (loader OR action) → clear the stale
// cookies, then send to login. The editor is a gated surface (ADR-0018 / root.tsx): an
// expired session must not be able to sit in it (John, 2026-06-25).
//
// Clearing the cookies is what makes this coherent. /login gates on `context.authed` =
// cookie PRESENCE, not validity — so a bare redirect on a still-present-but-dead cookie
// bounces straight back into the editor (the old "bounce to the Page tab"), and on a
// loader 401 that bounce becomes an infinite redirect LOOP. Clearing them (same path as
// logout.tsx → backend /api/auth/logout emits the Set-Cookie clears) makes the gate agree
// the session is dead, so login actually shows. Re-auth returns here via `next`; any
// in-progress edit was kept by the form's persistKey, so no work is lost.
export async function sessionExpiredRedirect(apiUrl: string, slug: string): Promise<never> {
  const headers = new Headers();
  try {
    const out = await fetch(`${apiUrl}/api/auth/logout`, {
      method: "POST",
      signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
    });
    for (const cookie of out.headers.getSetCookie()) headers.append("set-cookie", cookie);
  } catch {
    // Backend unreachable — redirect anyway; the cookie's own exp is the backstop.
  }
  throw redirect(`/login?next=/workbench/${slug}`, { headers });
}
