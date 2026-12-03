// Does this document render a hero? ONE rule, two readers (ADR-0093 / PERF-04).
//
// `page-view.tsx` decides whether to render an Image or Text Hero from the page's loader
// fields; `root.tsx` needs the same answer at RENDER time to put `data-hero-mode` on <html>,
// because in hero mode the hero owns the header region (app.scss keys off that attribute).
// It used to be set by an effect in HeroShell — which on a brochure document that loads no
// React never runs, and on a hydrated one paints the site header over the hero until
// hydration. Written once here so the two readers cannot disagree.

import type { UIMatch } from "react-router";

/** The loader fields the rule reads. */
export interface HeroFields {
  heroLayout?: unknown;
  heroText?: unknown;
  heroCode?: unknown;
}

/**
 * True when a hero renders for these fields. A Text Hero renders only when there is
 * something to render: the publish gate makes an empty one impossible to publish, but a
 * DRAFT preview can reach here mid-authoring, and a full-viewport takeover holding nothing
 * is the dishonest surface PQ-5 forbids.
 */
export function heroRenders(fields: HeroFields): boolean {
  if (fields.heroLayout === "image_hero") return true;
  return (
    fields.heroLayout === "text_hero" &&
    (fields.heroText != null || fields.heroCode != null)
  );
}

/** The document-level answer, from `useMatches()`: the leaf route's loader data. */
export function documentHasHero(
  matches: ReadonlyArray<Pick<UIMatch, "data">>,
): boolean {
  const leaf = matches[matches.length - 1];
  const data = leaf?.data;
  return !!data && typeof data === "object" && heroRenders(data as HeroFields);
}

/**
 * The rendered page's slug, from the same leaf loader data — for `data-page-slug` on
 * `<main>` (BACKLOG-0147). A site layer that wants a page-specific surface (a plum
 * masthead on /speaker, paper on /about) could only reach it through the Code body it
 * wraps — `main > .tlr-page-column:has(> [data-page="speaker"])`. Nothing above the body
 * carried the slug. Stamping it on the landmark is the honest hook: one attribute, every
 * site layer from now on, no `:has()` walk. Null on a document that is not a page (the
 * workbench, /login, an error), so the attribute is simply absent there.
 *
 * Only a string that looks like a slug is stamped. The loader data is ours, but this lands
 * in an attribute on every public page and a site-layer selector keys off it — `[a-z0-9-/]`
 * is the whole vocabulary a slug has, and refusing anything else costs nothing.
 */
export function documentPageSlug(
  matches: ReadonlyArray<Pick<UIMatch, "data">>,
): string | null {
  const leaf = matches[matches.length - 1];
  const data = leaf?.data;
  if (!data || typeof data !== "object") return null;
  const slug = (data as { slug?: unknown }).slug;
  if (typeof slug !== "string" || !/^[a-z0-9][a-z0-9/-]*$/.test(slug)) return null;
  return slug;
}
