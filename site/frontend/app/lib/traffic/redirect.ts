// The 404 ledger's "Add redirect" (BACKLOG-0265 S4; Jony §4.2–4.3, D-34–D-36; Orly M-5).
//
// THE PATHS HERE ARE ATTACKER-WRITTEN. A scanner chooses what it asks for, so a 404 row's path
// can be `//evil.example/x` or carry a CRLF. The redirect map writes its `new_path` verbatim
// into a Location header, which makes it an open-redirect surface; `schemas/redirects.py` is
// the defense and stays the authority. `validateSitePath` below MIRRORS it so the panel can
// say "that isn't an address on this site" before a round trip, and so a test can prove the
// pre-filled FROM meets the same rules the server applies. The server validates again; nothing
// here is trusted by the backend, and nothing is written without the owner's click.

import type { PublishedPage } from "./ledger-types";

// schemas/redirects.py `_FORBIDDEN_CHARS`: C0 controls (CR/LF among them), DEL, and a space.
const FORBIDDEN = /[\x00-\x1f\x7f ]/;

export type PathCheck = { ok: true; path: string } | { ok: false; reason: string };

/** Mirror of `validate_site_path` (strip, drop the trailing slash, reject every escape shape). */
export function validateSitePath(raw: string): PathCheck {
  let path = raw.trim();
  if (path.length > 1 && path.endsWith("/")) path = path.replace(/\/+$/, "") || "/";
  if (!path) return { ok: false, reason: "Enter an address on this site, starting with /." };
  if (FORBIDDEN.test(path) || path.includes("\\") || path.startsWith("//") || !path.startsWith("/")) {
    return { ok: false, reason: "That isn't an address on this site. It must start with a single /." };
  }
  return { ok: true, path };
}

/** §9.7: each skip reason the backend reports (core/redirects.py), in the owner's words. */
export function redirectSkipWords(reason: string, from: string, to: string): string {
  if (reason === "self-redirect") return "That's the same address. Choose a different page.";
  if (reason.startsWith("chain: new_path")) {
    return `${to} already redirects somewhere else. Send ${from} straight to the final page instead.`;
  }
  if (reason.startsWith("chain:")) {
    return `Another old address already redirects to ${from}, and a redirect can't lead to another redirect.`;
  }
  if (reason === "old_path collides with a live page") {
    return `${from} is a live page now, so there's nothing to redirect.`;
  }
  return `The server didn't add it: ${reason}.`;
}

/** `GET /api/pages` (public, published only) → each page's real address and title. Rows of an
 *  unexpected shape are skipped, the same tolerance `routes/sitemap.tsx` gives this list. */
export function publishedPages(list: unknown): PublishedPage[] {
  if (!Array.isArray(list)) return [];
  const out: PublishedPage[] = [];
  for (const row of list as Record<string, unknown>[]) {
    if (!row || typeof row.slug !== "string" || typeof row.title !== "string") continue;
    const parent = typeof row.parent_slug === "string" && row.parent_slug ? `/${row.parent_slug}` : "";
    out.push({ path: row.is_home === true ? "/" : `${parent}/${row.slug}`, title: row.title });
  }
  return out;
}
