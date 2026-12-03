// Blog index JSON-LD (BLOG-04 / AC-BLOG04.05). The /blog index emits a schema.org
// `Blog` node whose `blogPost[]` carries ONE lean record per post on the CURRENT
// page: headline + url + datePublished — and NEVER `articleBody`. A Blog node with
// 50 full bodies is a page answer engines skip (Madi); the index front-loads the
// list, the bodies live on each post's own page (BLOG-02b emits BlogPosting there).
//
// Emitted from the module's OWN render: BlogIndex renders the returned node into a
// <script type="application/ld+json"> via the shared `serializeJsonLd` (which owns the
// `<`-escape guard). This builder returns a PLAIN OBJECT and does NO serialization itself —
// the same object-in/core-serializes contract as blog-post-jsonld (ADR-0041), which also
// keeps this file free of any core import so it unit-tests standalone.
import type { IndexPost } from "./blog-index";
import { absoluteUrl, postPath } from "./blog-index";

interface BlogPostNode {
  "@type": "BlogPosting";
  headline: string;
  url: string;
  datePublished: string;
  /** The post's ALBUM-02 effective cover as an absolute serve URL (`/api/media/{id}`), when it
   *  resolved one. Omitted (not null/"") on a coverless post — an absent key is honest, a hollow
   *  one is not. A modest AEO win: the answer engine gets a representative image per list item. */
  image?: string;
}

interface BlogNode {
  "@context": "https://schema.org";
  "@type": "Blog";
  name: string;
  url: string;
  publisher: { "@type": "Organization"; name: string };
  blogPost: BlogPostNode[];
}

export interface BlogJsonLdInput {
  /** The mount pillar's slug (roots each post URL: /{pageSlug}/{post}). */
  pageSlug: string;
  /** The index title (the pillar page title, e.g. "Blog"). */
  indexTitle: string;
  /** Site/Organization name — the publisher (a NAME, never an author email). */
  siteName: string;
  /** Bare domain for absolute URLs; '' → same-origin relative. */
  siteDomain: string;
  /** The posts on the CURRENT page only (≤ page size — the token-budget discipline). */
  posts: readonly IndexPost[];
}

/**
 * Build the `Blog` node for the current index page as a PLAIN OBJECT (core serializes it).
 * Always returns a document (even with zero posts — an empty `blogPost: []` is an honest
 * "this blog has no posts yet", distinct from claiming content it lacks).
 */
export function blogIndexJsonLd(input: BlogJsonLdInput): BlogNode {
  return {
    "@context": "https://schema.org",
    "@type": "Blog",
    name: input.indexTitle,
    url: absoluteUrl(input.siteDomain, `/${input.pageSlug}`),
    publisher: { "@type": "Organization", name: input.siteName },
    blogPost: input.posts.map((p) => {
      const node: BlogPostNode = {
        "@type": "BlogPosting",
        headline: p.title,
        url: absoluteUrl(input.siteDomain, postPath(input.pageSlug, p.slug)),
        // The real publish date (BLOG-06), matching the VISIBLE card (BlogIndex renders
        // `publishedAt ?? createdAt` too) so the machine-readable date and the human date
        // never disagree — the created_at-vs-published_at drift finding-#1 fixed on the card,
        // here on the structured-data surface (an AEO-first blog can't ship the create
        // timestamp as datePublished). Fallback to createdAt on a pre-column/unbackfilled row.
        datePublished: p.publishedAt ?? p.createdAt,
        // NB: no `articleBody` — deliberate (AC-BLOG04.05).
      };
      // The cover as an absolute serve URL, ONLY when the post resolved one (honest-empty:
      // no `image` key otherwise). Built inline — this file keeps zero core imports so it
      // unit-tests standalone (the module-JSON-LD posture), so it composes the /api/media
      // path itself rather than importing core's `mediaSrc`.
      if (p.cardMediaId) {
        node.image = absoluteUrl(
          input.siteDomain,
          `/api/media/${encodeURIComponent(p.cardMediaId)}`,
        );
      }
      return node;
    }),
  };
}
