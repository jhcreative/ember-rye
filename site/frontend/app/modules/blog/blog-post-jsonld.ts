// BlogPosting JSON-LD for a single post page (BLOG-02b / AC-BLOG02.05–08). A blog "post"
// is a CORE child page of the `/blog` pillar (ADR-0039/0040) rendered by core — so this
// node is contributed through the ADR-0041 structured-data seam: core calls the blog
// module's `pageJsonLd`, this builder returns a PLAIN OBJECT, and CORE serializes +
// `<`-escapes it (serializeJsonLd). This file therefore does its own NO escaping and has
// ZERO core imports, so it unit-tests standalone (the blog-index.ts / byline.ts posture).
//
// It is the per-post sibling of blog-jsonld.ts's index `Blog` node: the index lists lean
// entries (headline + url + date, no body), each post page then carries the full
// `BlogPosting` an answer engine reads to cite the article.
import { displayName, type DisplayNameUser } from "./byline";
import { absoluteUrl, postPath } from "./blog-index";

// Google truncates a BlogPosting headline past ~110 chars; cap so we never assert a
// headline the rich-results pipeline would reject. A trailing ellipsis marks the cut.
const HEADLINE_MAX = 110;

function cappedHeadline(title: string): string {
  const t = title.trim();
  return t.length <= HEADLINE_MAX ? t : `${t.slice(0, HEADLINE_MAX - 1).trimEnd()}…`;
}

export interface PostJsonLdInput {
  /** The mount pillar's slug (roots the post URL: /{pillar}/{post}). */
  pillarSlug: string;
  /** The post's own slug. */
  postSlug: string;
  /** The post title → headline (capped) + the node's identity. */
  title: string;
  /** 'published' | 'draft' — a draft returns null (emit nothing, AC-BLOG02.07). */
  status: string;
  /** ISO-8601 create time → the null-safe FALLBACK for datePublished when `publishedAt` is
   *  absent (a published-but-unbackfilled row). */
  createdAt: string;
  /** ISO-8601 last-edit time → dateModified. */
  updatedAt: string;
  /**
   * ISO-8601 first-class publish date (BLOG-06) → `datePublished` when present. The SAME value
   * the post-detail template shows as the visible post date (BLOG-10, AC-10.02), so the
   * structured-data date and the on-screen date cannot drift. Null/absent on a draft (which
   * emits no node anyway) or a pre-column row → falls back to `createdAt`, never `updatedAt`.
   */
  publishedAt?: string | null;
  /** meta description → schema.org `description`; null/absent → omitted. */
  metaDescription?: string | null;
  /** Hero media UUID → absolute `image`; null/absent → omitted (no hollow field). */
  heroMediaId?: string | null;
  /** BACKLOG-0206 (Madi F-7) — the post's EFFECTIVE cover (thumbnail → hero → gallery → block),
   *  the `image` when there is no hero. A post's picture is its Cover Image (John's template
   *  ruling, 2026-09-23), so hero-only left those posts' BlogPosting without one. */
  coverMediaId?: string | null;
  /** BACKLOG-0342 — that image's library credit (core's `shareImageCredit`, the SAME hero-else-
   *  cover pick as `image` here). Set → `image` is an `ImageObject` carrying it as `creditText`. */
  imageCredit?: string | null;
  /** Site/Organization name — the publisher, and the author fallback (a NAME, never an email). */
  siteName: string;
  /** Bare domain for absolute URLs; '' → same-origin relative. */
  siteDomain: string;
  /**
   * The author's name fields, resolved server-side from the roster keyed by the page's
   * author. OMITTED/NULL under AUTH-min (no public roster) → the author falls back to the
   * site Organization. NEVER an email — this shape has no email field, so the login email
   * the page stores cannot reach the node (Orly B-5, structural).
   */
  author?: DisplayNameUser | null;
  /**
   * BACKLOG-0582 — the site-relative path of the page about the author (the backend's
   * `author_url`: the published page whose own structured data declares that Person). A Person
   * author carries it as an absolute `url`; null/absent, or no domain → the author as before.
   */
  authorUrl?: string | null;
}

/**
 * Build the `BlogPosting` node for one post as a PLAIN OBJECT — or `null` when the post
 * must not be described (a DRAFT, or an empty title). Core serializes a non-null node.
 *
 * `author`: a `Person` when a display NAME resolves (first/last present), else the site
 * `Organization` (AC-BLOG02.06). The email is never a candidate — `displayName` has no
 * access to one, and this builder never receives one.
 */
export function blogPostingNode(input: PostJsonLdInput): object | null {
  // AC-BLOG02.07 — a draft post emits nothing. (A public crawler already 404s a draft;
  // this also covers an authenticated admin previewing the draft at its real URL.)
  if (input.status !== "published") return null;
  const headline = cappedHeadline(input.title);
  if (!headline) return null; // never assert a titleless post

  const url = absoluteUrl(input.siteDomain, postPath(input.pillarSlug, input.postSlug));

  // AC-BLOG02.06 — a resolved display name → Person; otherwise the site Organization.
  // displayName returns the fallback (siteName) when no name field is set; we branch on
  // whether a real Person name resolved so the fallback becomes an Organization, not a
  // Person whose name is really the site.
  const personName = displayName(input.author, "");
  const author: Record<string, string> = personName
    ? { "@type": "Person", name: personName }
    : { "@type": "Organization", name: input.siteName };
  const authorPath = (input.authorUrl ?? "").trim();
  if (personName && authorPath.startsWith("/") && input.siteDomain.trim())
    author.url = absoluteUrl(input.siteDomain, authorPath);

  const node: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline,
    // BLOG-06/BLOG-10 — the real publish date, created_at as the null-safe fallback (never
    // updated_at). The visible post date reads the same source, so the two match (AC-10.02).
    datePublished: (input.publishedAt ?? "").trim() || input.createdAt,
    dateModified: input.updatedAt,
    author,
    publisher: { "@type": "Organization", name: input.siteName },
    mainEntityOfPage: url,
    url,
  };
  const description = (input.metaDescription ?? "").trim();
  if (description) node.description = description;
  const imageId = input.heroMediaId || input.coverMediaId;
  if (imageId) {
    const url = absoluteUrl(input.siteDomain, `/api/media/${imageId}`);
    const credit = (input.imageCredit ?? "").trim();
    // A bare URL until there is something to say about the picture: no hollow ImageObject.
    node.image = credit ? { "@type": "ImageObject", url, creditText: credit } : url;
  }
  return node;
}
