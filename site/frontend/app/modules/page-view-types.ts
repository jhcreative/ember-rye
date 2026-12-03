// The page view a module's JSON-LD and body hooks receive, kept beside the module contract
// (types.ts) rather than inside it: that file is past the source-length review limit (BACKLOG-0233)
// and may not grow, so when BACKLOG-0342 added `shareImageCredit` the view moved here. Re-exported
// from types.ts, so every import path is unchanged. Same contract, same owner.

/**
 * A SANITIZED projection of a core page, passed to a module's `pageJsonLd` hook
 * (BLOG-02b / ADR-0041). Deliberately a slim, email-free view of PageRead: it carries
 * only what a module needs to describe the page as structured data. `Page.author` (the
 * operator's LOGIN EMAIL) is intentionally ABSENT — a module physically cannot emit it
 * into JSON-LD, which is the structural half of the no-email guarantee (Orly B-5); the
 * byline resolver is the behavioural half.
 */
export interface ModulePageView {
  /** The page's UUID (ADR-0046). The key a module's extension read needs — e.g. Ecom
   *  fetches `product_ext` by page id to build the Offer. Absent from the sanitized view
   *  before ADR-0046; added because a data-carrying extension (unlike Blog) cannot build
   *  its node from title/slug alone. */
  id: string;
  /** The page's own slug (the post slug for a blog post). */
  slug: string;
  title: string;
  /** The parent pillar's slug — the dispatch signal: a module claims a page whose parent
   *  pillar it owns (e.g. blog claims `parentSlug === 'blog'`). Non-null: core gates the hook
   *  to CHILD pages only (`if (!page.parent_slug) return []`), so a top-level page never
   *  reaches a `pageJsonLd`, and a hook never sees a null here. */
  parentSlug: string;
  /** BACKLOG-0501 — the module the parent pillar MOUNTS (`'blog'`), or null for a child of an
   *  ordinary page. The claim signal: the pillar's slug is the author's to rename, its
   *  module_key is not, so a module claims `parentModuleKey === '<its key>'` and builds URLs
   *  from `parentSlug`. */
  parentModuleKey: string | null;
  /** 'published' | 'draft' — a module MUST emit nothing for a draft (AC-BLOG02.07). */
  status: string;
  /** ISO-8601 create time → the created timestamp; the null-safe fallback for the publish
   *  date when `publishedAt` is absent (a published-but-unbackfilled row). */
  createdAt: string;
  /** ISO-8601 last-edit time → dateModified. */
  updatedAt: string;
  /**
   * The first-class publish timestamp (BLOG-06), or null (a draft, or a pre-column row).
   * The post-detail template shows this as the human post DATE, and a module's `pageJsonLd`
   * emits it as `datePublished` — ONE source, so the visible date and the structured-data
   * date cannot drift (AC-10.02). Prefer `publishedAt ?? createdAt`: the real publish date is
   * set once and immune to content edits; created_at is the stable fallback, never
   * updated_at (which re-dates on every save — the BLOG-06 bug this replaced).
   */
  publishedAt: string | null;
  /** The page's meta description (SEO/AEO sentence), or null. */
  metaDescription: string | null;
  /**
   * The email-free author-name projection (BLOG-07). The authoring operator's
   * `{first_name, last_name}` — resolved SERVER-SIDE from their User row — or null
   * when no name resolves. `byline.displayName` joins these into a human name and
   * falls back to the site/Organization name when null/blank (so a module emits
   * `BlogPosting.author` as a `Person` with a real name, else the `Organization`).
   *
   * DELIBERATELY the name parts, NEVER `Page.author` (the operator's LOGIN EMAIL):
   * moduleViewOf copies this field and never the email, so the email is structurally
   * absent from everything a module can emit — the structural half of the no-email
   * guarantee (Orly B-5), the byline resolver being the behavioural half.
   */
  authorDisplayName: {
    first_name?: string | null;
    last_name?: string | null;
  } | null;
  /** BACKLOG-0582 — the site-relative path of the page about the author (the published page
   *  whose structured data declares that Person), or null. `BlogPosting.author.url` reads it. */
  authorUrl: string | null;
  /** Media-library UUID of the hero image, or null → the post's lead image. */
  heroMediaId: string | null;
  /** The page's authored COVER (`thumbnail_media_id`), or null. Beside `heroMediaId` because
   *  a module rendering a page's body may legitimately want the image the rest of the app
   *  uses to represent that page — the ecom cart shows it beside the line (M3a, 2026-08-03).
   *  General rather than commerce-specific: any module with a card or a list wants the same. */
  thumbnailMediaId: string | null;
  /** The page's EFFECTIVE cover (`card_media_id`, ALBUM-02): thumbnail → hero → first gallery
   *  image → first image block → null, resolved SERVER-SIDE by the same chain the pillar's
   *  card grid renders. A module that pictures a page should read THIS, not
   *  `thumbnailMediaId` — the ecom cart line cached the authored value from the product page
   *  and the resolved one from the shop card, so one product had a picture from one door and
   *  none from the other (John, 2026-09-20). */
  cardMediaId: string | null;
  /** BACKLOG-0342 — the credit of the picture the page SHARES (the hero, else the cover; the
   *  same one og:image and a JSON-LD `image` use), from the library, or null. A module emitting
   *  that picture as an `ImageObject` puts it in `creditText`. */
  shareImageCredit?: string | null;
  /** BACKLOG-0403 — the page carries a tag flagged `feature_layout` (core's
   *  `carriesFeatureLayout`, the same answer the listen-row predicate gets). A module that owns
   *  a body template with a feature variant reads THIS — the blog marks the post's article
   *  `tlr-post--feature`, which is what scopes its fold. Optional so a view built by an older
   *  caller reads as off, never as a guessed feature. */
  featureLayout?: boolean;
  /** BACKLOG-0503 — a feature tag on the page has its cover lightbox on (core's
   *  `carriesFeatureLightbox`). The blog makes the feature cover a control that opens it.
   *  Optional: absent reads as off, so a view from an older caller renders today's cover. */
  featureLightbox?: boolean;
  /** BACKLOG-0505 — the feature layout's composition (core's `featureVariantOf`): `image-led`
   *  puts the cover in the larger column with the head, byline and lead beside it. Absent reads
   *  as `text-led`, today's fold. */
  featureVariant?: "text-led" | "image-led";
  // REMOVED (ECOM-GAL-01, 2026-08-06): `unplacedGalleryNames`. It carried the page's
  // gallery bindings core had not already emitted, and its single consumer placed the
  // FIRST of them above the product fold. That made the fold gallery a function of what
  // the author did NOT do: placing a gallery in the body removed it from the fold, so the
  // explicit act produced the opposite of the intent, silently (PQ-5). A module that wants
  // one of the page's galleries now STORES which one and asks for it by name — see
  // `ModuleEntry.placedGalleryNames` for the editor half of that contract.
}
