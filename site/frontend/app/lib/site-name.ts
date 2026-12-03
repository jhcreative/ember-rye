// The site's wordmark — the ONE resolved value every surface that names the site prints.
//
// The name is stored as two columns, `site_settings.site_title` and `site_subtitle`. Until
// now only the header and hero lockups combined them; every other surface read `site_title`
// alone, so a practice called "Bloom Integrated Health" told three different stories about
// its own name depending on which layer rendered it — "© 2026 Bloom" in the footer, "Bloom"
// in the RSS channel and every <title>, and the full name in the header (BACKLOG-0033).
//
// AMENDS the 2026-08-01 contract (migration 20260801_0039, ADR-0069). That decision made
// `site_subtitle` the second LINE of a typographic lockup and deliberately kept it out of
// <title>, JSON-LD and feed titles, on the reasoning that those want the site's NAME and a
// tagline in them is noise. John reversed it on 2026-08-07 — *"all representations of the
// site name (ie, the footer) should reflect the combined wordmark of site + subtitle"* —
// which redefines the column from "a second line" to "the second half of the name".
//
// THE JOINER IS A SPACE, AND IT LIVES HERE. The lockup's line break is presentation; it is
// not part of the value. A caller that re-implements the join is how the two halves start
// disagreeing again, which is the entire defect this module exists to close.
const JOINER = " ";

/** The shape of the public site-settings read, narrowed to the identity fields. */
export type SiteNameSettings = {
  site_title?: string | null;
  site_subtitle?: string | null;
};

/**
 * Join the two halves into one wordmark.
 *
 * Total by construction: empty, null and whitespace-only parts are dropped before the join,
 * so no input produces a leading or trailing separator. A site with no subtitle — which is
 * every instance built before 2026-08-01, and every one whose operator never set one —
 * degrades to the title alone, unchanged.
 */
export function joinWordmark(
  title: string | null | undefined,
  subtitle: string | null | undefined,
): string {
  return [title, subtitle]
    .map((part) => (part ?? "").trim())
    .filter(Boolean)
    .join(JOINER);
}

/**
 * Resolve the wordmark from a site-settings payload the caller has already read.
 *
 * `envName` is the scaffold's PUBLIC_SITE_NAME, and it is the FALLBACK only — the editable
 * Site Title wins whenever it is set ("Site Title = one source", John 2026-06-29). Callers
 * that already hold a settings object must use this rather than fetching again: the module
 * render context reads settings once and carries the timezone off the same response.
 */
export function wordmarkFrom(
  settings: SiteNameSettings | null | undefined,
  envName: string,
): string {
  return joinWordmark(settings?.site_title?.trim() || envName, settings?.site_subtitle);
}

// BACKLOG-0270 — the name a <title> ends with. It lives here, beside the wordmark it may stand
// in for, because it is the one other answer to "what does this surface call the site"; the
// long why is in `lib/page-title`.
/** The root loader fields a <title> tail is made from. */
export type TitleTailData = { siteName?: string; titleSuffix?: string | null };

/**
 * What every <title> ends with (and the whole <title> at the site root): the suffix when one
 * is set, else the site name. Shared by `lib/page-title` and root.tsx's own `meta()`, so the bare
 * site-root title and every page title cannot disagree about it.
 *
 * `??` on the name, not `||`, on purpose: before 0270 an empty `siteName` yielded "" rather
 * than "Tailor", and unset must stay byte-identical.
 */
export function titleTail(data: TitleTailData | null | undefined): string {
  return data?.titleSuffix?.trim() || (data?.siteName ?? "Tailor");
}

// `fetchWordmark` (the API read, for a surface holding no settings) is in site-name.server.ts:
// it is server-only and bounded, and this file is also imported by root.tsx (BACKLOG-0257).
