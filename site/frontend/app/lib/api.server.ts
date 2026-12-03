// Server-only helpers for talking to the backend from loaders/actions.
//
// WHY cookie forwarding (and why .server): React Router loaders/actions use a
// plain `fetch` that does NOT auto-attach the request's cookies (unlike
// SvelteKit's load `fetch`). The backend's admin endpoints require the HttpOnly
// `tailor_session` cookie (require_admin). So every admin read/write forwards
// the caller's cookie header server-to-server. The frontend still never reads or
// parses the JWT — it only relays it (behavior-contract C-7).

import type { components } from "./api/types.gen";

export type PageListItem = components["schemas"]["PageListItem"];
export type PageRead = components["schemas"]["PageRead"];
export type PageCreate = components["schemas"]["PageCreate"];
export type PageUpdate = components["schemas"]["PageUpdate"];
export type PageOrderUpdate = components["schemas"]["PageOrderUpdate"];
// RENAME-01 — POST .../rename request/response. The rename is a dedicated verb
// (not a PageUpdate.slug field): see schemas/pages.py's PageRenameRequest docstring.
export type PageRenameRequest = components["schemas"]["PageRenameRequest"];
export type PageRenameResult = components["schemas"]["PageRenameResult"];
// The typed block union the editor reads/writes in Blocks mode (BLOCKS-01/03). A
// non-null array element of PageRead.blocks — the closed Section|Image|Media|Code set.
export type PageBlock = NonNullable<PageRead["blocks"]>[number];
export type ContentMode = PageRead["content_mode"];
// The page hero composition (HERO-01). Reused as-is from the generated Page schema —
// never hand-mirrored (DOD-2). 'image_hero' pairs with a hero_media_id.
export type HeroLayout = NonNullable<PageRead["hero_layout"]>;
// A media item as POST /api/media returns it (the upload result). The hero-upload
// action returns this verbatim so the client sets hero_media_id + shows the preview
// immediately (the master form is client-owned, not loader-revalidated).
export type MediaRead = components["schemas"]["MediaRead"];
export type TagRead = components["schemas"]["TagRead"];
export type TagBrief = components["schemas"]["TagBrief"];
export type TagCreate = components["schemas"]["TagCreate"];
export type TagUpdate = components["schemas"]["TagUpdate"];
export type SiteSettingsRead = components["schemas"]["SiteSettingsRead"];
export type SiteSettingsUpdate = components["schemas"]["SiteSettingsUpdate"];
// ADR-0027 — the four-tier role hierarchy + Authors tab (users list/create/delete).
export type UserRead = components["schemas"]["UserRead"];
export type UserCreate = components["schemas"]["UserCreate"];
export type WhoAmI = components["schemas"]["WhoAmI"];

/** Headers that forward the session cookie (and optionally set JSON content-type). */
export function backendHeaders(request: Request, json = false): Record<string, string> {
  const headers: Record<string, string> = {};
  const cookie = request.headers.get("cookie");
  if (cookie) headers.cookie = cookie;
  if (json) headers["content-type"] = "application/json";
  return headers;
}

/** Forward the ORIGINATING client's IP on a server-to-server *credential* call.
 *
 *  WHAT THIS DEFENDS AGAINST. The browser never calls the backend directly (C-7), so a
 *  login arrives at the backend over the docker network with the FRONTEND CONTAINER as
 *  its socket peer. `core.request_context.client_ip` then falls back to that peer, and
 *  two controls that are keyed on the caller's identity silently stop being keyed on
 *  anything:
 *    · `login_limiter` / `password_reset_limiter` (5 per 60s, per IP) collapse into ONE
 *      global bucket, so five failures by anyone lock out everyone — and a UI-path
 *      attacker shares a bucket with legitimate users instead of being isolated in their
 *      own. The limiter exists to bound automated guessing (C-1, ADR-0027 review); a
 *      single shared key is not that bound.
 *    · every `auth.login` / `auth.login_failed` audit row records the container's
 *      address, so T-R1's trail cannot answer WHERE a login came from.
 *  Found live on curationapp.com: three real failed logins recorded `172.18.0.4`.
 *
 *  WHY NOT IN `backendHeaders`. Adding the header everywhere would be wrong, not merely
 *  wider. `RequestGuardMiddleware` treats "carries X-Forwarded-For" as "is external" and
 *  applies `general_limiter` (120 per 60s per IP) only to those. That exemption is load-
 *  bearing: ONE SSR page render fans out into many backend reads, so forwarding the
 *  visitor's IP on the render path would throttle real visitors browsing normally. The
 *  credential routes are the opposite shape — a handful of deliberate requests where the
 *  caller's identity IS the thing being rate-limited and audited.
 *
 *  SPOOFING. The value is passed through verbatim rather than rebuilt. Caddy APPENDS the
 *  peer it saw, so a client-supplied `X-Forwarded-For: 1.2.3.4` arrives as
 *  `1.2.3.4, <real>`; `client_ip` reads the Nth entry from the RIGHT and so still returns
 *  the real address. Re-deriving or trimming the chain here would break that arithmetic.
 *  Absent header → absent header: the internal/test path stays exempt as it is today. */
export function forwardedForHeaders(request: Request): Record<string, string> {
  const forwarded = request.headers.get("x-forwarded-for");
  return forwarded ? { "x-forwarded-for": forwarded } : {};
}

/** Pull a human-readable message out of the backend's error response. Handles BOTH the
 *  app's `{error:{code,message}}` envelope AND FastAPI/Pydantic validation errors, which
 *  arrive as a `detail` array of {loc, msg} — surfacing the first field path + message
 *  ("blocks.0.section.image.placement: Field required") instead of a generic "Save
 *  failed", so the author sees WHICH field failed (honest errors — FORMS-02 / PQ-5). */
export async function backendErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as {
      error?: { message?: string };
      detail?: Array<{ loc?: (string | number)[]; msg?: string }> | string;
    };
    if (body?.error?.message) return body.error.message;
    if (Array.isArray(body?.detail) && body.detail.length > 0) {
      const first = body.detail[0];
      const loc = (first.loc ?? []).filter((p) => p !== "body").join(".");
      const msg = first.msg ?? "invalid";
      return loc ? `${fallback} (${loc}: ${msg})` : `${fallback} (${msg})`;
    }
    if (typeof body?.detail === "string") return `${fallback} (${body.detail})`;
  } catch {
    // non-JSON body — use the fallback
  }
  return fallback;
}
