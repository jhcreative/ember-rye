// The render pipeline's shared pieces: the generated-schema aliases every part reads, the page's
// own JSON-LD, the Text Hero's code, and the JSON-LD origin.
//
// Moved verbatim out of render-page.server.ts (BACKLOG-0233); behaviour unchanged.
import { compileString } from "sass";
import type { components } from "./api/types.gen";
import { serializeJsonLd } from "./jsonld/serialize";
import { buildIife, scopeCss, HERO_CODE_SCOPE_ATTR } from "./scope.server";
import { pageStructuredDataJsonLd, profilePageDescribesPage } from "./page-structured-data";
import { collectionPageJsonLd } from "./jsonld/site-nodes";
import { siteOrigin } from "./site-url";

export type PageRead = components["schemas"]["PageRead"];

export type TagRead = components["schemas"]["TagRead"];

export type PageListItem = components["schemas"]["PageListItem"];

export type RedirectResolve = components["schemas"]["RedirectResolveResponse"];

// FeedBinding is a discriminated union on `kind` (FEEDS-03, ADR-0033); a field-level
// union is inlined by openapi-typescript rather than emitted as a named schema, so we
// reference the members. The render only reads the shared `name` off a binding here.
export type FeedBinding =
  | components["schemas"]["RssFeedBinding"]
  | components["schemas"]["StaticFeedBinding"]
  | components["schemas"]["ModuleFeedBinding"];

export type GalleryBinding = components["schemas"]["GalleryBinding"];

export type PageBlock = NonNullable<PageRead["blocks"]>[number];

// The page's own schema.org WebPage node — carries the meta description into the JSON-LD so
// answer engines get it as structured data too, not only the <meta name="description">
// (Madi, 2026-07-04). Emitted ONLY when the operator set a description (honest-empty — no
// hollow node). SAFETY: serialize then escape `<` → < so a description containing
// `</script>` can't break out of the <script type="application/ld+json"> element (the same
// posture as faq-jsonld / feed-jsonld).
export function webPageJsonLd(
  name: string,
  description: string,
  headline?: string,
): string {
  return serializeJsonLd({
    "@context": "https://schema.org",
    "@type": "WebPage",
    name,
    description,
    // HERO-02 (Madi, 2026-07-28). `name` is the page's NAME — its title, which still drives
    // <title>, the nav label and the card. On every layout but one, that is also the visible
    // <h1>. A Text Hero is the exception: its h1 is the author's headline, so `name` and the
    // page's primary heading legitimately differ, and an agent reading only the structured
    // data would carry away a topic anchor the page does not visibly assert.
    //
    // `headline` (CreativeWork, which WebPage inherits) closes that gap by stating the h1
    // that is actually on the page — a fact, not a signal. Emitted ONLY when a headline
    // exists and differs from the name: repeating the title as its own headline would be
    // padding the graph, which is the citation-gaming line (PQ-5, and Madi's hard veto).
    ...(headline && headline !== name ? { headline } : {}),
  });
}

/** The page's own entity as a one-or-zero element list, for spreading into `jsonLd`.
 *  `siteName` reads the site's name, and is called only for a Service (its provider), so no
 *  other page pays the settings read (BACKLOG-0500). */
export async function ownEntityJsonLd(
  page: PageRead,
  siteName: () => Promise<string>,
  headline?: string,
): Promise<string[]> {
  const data = page.structured_data;
  const ld = pageStructuredDataJsonLd(
    data,
    jsonLdOrigin(),
    data?.type === "Service" ? await siteName() : "",
    page.meta_description,
    // The same rule webPageJsonLd keeps: the h1 only when it is not the title (m-4).
    headline && headline !== page.title ? headline : undefined,
  );
  return ld ? [ld] : [];
}

/**
 * The node that describes the page ITSELF, one of three (BACKLOG-0500), so a page is described
 * once, as what it is:
 *   - a pillar with a published list is a CollectionPage whose mainEntity is that ItemList;
 *   - a page whose own entity is a ProfilePage is described by that node (ownEntityJsonLd);
 *   - any other page with a meta description is the plain WebPage, as before.
 */
export function pageNodeJsonLd(
  page: PageRead,
  itemList: Record<string, unknown> | null,
  headline: string | undefined,
): string[] {
  if (itemList) {
    return [
      serializeJsonLd(
        collectionPageJsonLd({
          name: page.title,
          url: siteUrlOf(page.parent_slug ? `/${page.parent_slug}/${page.slug}` : `/${page.slug}`),
          description: page.meta_description,
          headline,
          itemList,
        }),
      ),
    ];
  }
  // A ProfilePage stands in for the WebPage only when it has a Person to state; a blank name
  // serializes to nothing, and the page keeps its WebPage node (v1.1.6 cold review m-4).
  if (profilePageDescribesPage(page.structured_data) || !page.meta_description) return [];
  return [webPageJsonLd(page.title, page.meta_description, headline)];
}

function siteUrlOf(path: string): string | null {
  const origin = jsonLdOrigin();
  return origin ? `${origin}${path}` : null;
}

// ---- HERO-02: the Text Hero composition ------------------------------------
//
// The copy projection (`heroTextViewOf`) lives in ./hero-text so the client component can
// share the type and so the paragraph-splitting rule is unit-testable — this repo has no
// component-test tooling, making `app/lib/*` the only layer tests can reach. What stays
// here is the half that genuinely needs the server: compiling SCSS.

type HeroTextSchema = NonNullable<PageRead["hero_text"]>;

/**
 * Assemble the hero's code slot exactly as a CodeBlock is assembled (ADR-0005 trust
 * posture unchanged): raw html verbatim, scss compiled + scoped, js IIFE-wrapped.
 *
 * The scope anchor is `data-hero-code`, NOT `data-page`. Sharing the page's anchor would
 * be a silent wrong-element bug in two directions: `buildIife` resolves its root with
 * querySelector (first match in document order, and the hero renders first), and
 * slider-enhance.ts queries the bare `[data-page]`. Neither would error; both would just
 * be wrong.
 */
export function assembleHeroCode(
  hero: HeroTextSchema | null | undefined,
  slug: string,
): { html: string; css: string; iife: string } | null {
  const code = hero?.code;
  if (!code) return null;
  const html = code.html ?? "";
  const js = code.js ?? "";
  const scss = code.scss ?? "";
  if (!html.trim() && !js.trim() && !scss.trim()) return null;
  let css = "";
  if (scss.trim()) {
    try {
      css = scopeCss(compileString(scss).css, slug, HERO_CODE_SCOPE_ATTR);
    } catch (e) {
      // Same posture as the CodeBlock branch: a bad stylesheet costs its own styles, not
      // the page. Logged so it is not silent.
      console.error(`[HERO-02] hero code SCSS compile error for ${slug}:`, e);
    }
  }
  return {
    html,
    css,
    iife: js.trim() ? buildIife(js, slug, HERO_CODE_SCOPE_ATTR) : "",
  };
}

/** The site's public origin for absolute JSON-LD URLs — PUBLIC_SITE_DOMAIN, never the request
 *  (BACKLOG-0208: behind Caddy the request is http://). Null when unset → relative paths. */
export function jsonLdOrigin(): string | null {
  return siteOrigin(process.env.PUBLIC_SITE_DOMAIN);
}
