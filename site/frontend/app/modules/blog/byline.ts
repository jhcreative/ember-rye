// Byline display-name resolver (BLOG-04, Orly B-5). A post byline must render a
// DISPLAY NAME — never `Page.author`, which stores the operator's LOGIN EMAIL.
// Publishing that email to the open web (and into RSS) is the leak this guards.
//
// Resolution (ADR-0027 first/last):
//   1. "First Last" when either name field is set (trimmed, either alone is fine).
//   2. Otherwise the site/Organization name — the honest publisher fallback.
//   3. NEVER the email. This module has no code path that returns an email; the
//      email is not even a parameter, so a byline can't accidentally fall through
//      to it. BLOG-02b wires this on the post page (user resolved from the roster
//      keyed by Page.author, an email that stays server-side).

/** The name fields this resolver reads — a structural subset of the core user shape. */
export interface DisplayNameUser {
  first_name?: string | null;
  last_name?: string | null;
}

/**
 * A human display name for a byline. `user` may be null/undefined (unknown author
 * or a roster miss); `fallbackName` is the site/Organization name to show instead.
 * Returns a non-empty name as long as `fallbackName` is non-empty — and never an
 * email (the resolver has no access to one).
 */
export function displayName(
  user: DisplayNameUser | null | undefined,
  fallbackName: string,
): string {
  const first = (user?.first_name ?? "").trim();
  const last = (user?.last_name ?? "").trim();
  const full = [first, last].filter(Boolean).join(" ");
  return full || fallbackName.trim();
}
