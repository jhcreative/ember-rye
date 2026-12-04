// Where a site alteration may render — the ONE place that decides (ADR-0076).
//
// Alterations reach PUBLIC ROUTES ONLY. `/login`, `/workbench` and every admin surface are
// outside the alteration system entirely: no CSS, no JS, no scoped exception. John, 2026-08-09:
// *"block all changes to login/workbench code — if they're going that far they can host it and
// the consequences themselves."*
//
// The reasoning is ownership before it is security. The admin surface is OURS — the thing we
// maintain and upgrade across every instance — and an alteration layer reaching into it would
// make every future editor change a compatibility question against arbitrary per-instance code.
// That also disposes of the scoped middle ground: a scoped exception is still a seam, and seams
// widen.
//
// THIS FUNCTION IS THE EMISSION BOUNDARY, and it is deliberately one function rather than a
// condition written at each call site. A new admin route inherits the guarantee by adding its
// prefix HERE, not by whoever adds it remembering to exclude it somewhere else.
//
// It is a DENY-list rather than an allow-list, and that choice is worth stating because the
// safer-looking option is the wrong one here: public routes are the open set (every page a
// client will ever author, at any slug), while admin routes are the closed, enumerable set we
// ship. An allow-list would have to be updated for every new client page and would fail CLOSED
// in a way that silently drops a client's alteration from their own site.

// THE ONE LIST (BACKLOG-0584, ADR-0076 amendment 2026-12-03). The admin surface (`/workbench`, `/login`), the gated tool
// prefixes (`/ops`) and the two pages that carry a credential or a reset token in their URL (`/forgot-password`,
// `/reset-password`). Until v1.1.11 this list held only the first two, and 0575's `SCRIPT_BARRED_PREFIXES` held all
// five: the site's CSS and JS layer (and the analytics tag, which reads the same predicate) still rendered on the
// password pages, where the token is in the address. page-script.ts now reads this list rather than keeping its own.
export const BARRED_PREFIXES = [
  "/workbench",
  "/login",
  "/ops",
  "/forgot-password",
  "/reset-password",
] as const;

/** True when this pathname is an admin surface, where no alteration may render. */
export function isAdminSurface(pathname: string): boolean {
  // Lowercased (Orly's N1, v1.1.10): the router matches `/Login` to the login route, so a
  // case-sensitive check let the site's JS layer render in the login document.
  const path = pathname.toLowerCase();
  return BARRED_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`));
}

/** True when a site alteration may render on this pathname. The only caller that matters. */
export function alterationsMayRender(pathname: string): boolean {
  return !isAdminSurface(pathname);
}
