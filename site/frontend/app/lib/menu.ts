// Menu shape + helpers for the sitewide layout chrome (S2-CMS-02; refined by
// UPM-03 / ADR-0010).
//
// The shape is the projection of CMS-01's `pages` resource that the layout
// actually needs. CMS-01's full /api/pages payload may include more fields
// (created_at, updated_at, body, etc.); we narrow to {slug, title, sort_order,
// is_home, parent_slug} on the server side (in the root loader) so the client
// bundle doesn't ship fields it doesn't use (BP-3 / Tufte data-ink).
//
// Top-nav policy (UPM-03 AC-UPM03.05, refines behavior-contract C-4; two-level
// dropdown added by ADR-0032):
//   - The header lists top-level pages. Each pillar carries its children ONE
//     LEVEL DOWN in a hover/focus dropdown (buildMenuTree → SiteNav). (This
//     corrects the pre-ADR-0032 claim that children "never appear in top nav" —
//     ADR-0010 §2 is corrected to match; a child now surfaces in its pillar's
//     dropdown, not only on the pillar page/breadcrumb.)
//   - EXCEPTION — a module pillar (page_mode='module', e.g. /blog per ADR-0039)
//     renders its OWN surface (an index), so its children are browsed in the body,
//     NOT listed in nav. buildMenuTree returns children: [] for a module pillar so
//     "dozens of child pages" don't flood the dropdown (BLOG-03). Suppression is
//     nav-only: each child keeps its /{parent}/{child} route and its sitemap entry.
//   - Home is excluded from the rendered list entirely (the site name in the
//     header is the home link). "Home first" is honored by that header link
//     sitting left of the nav.
//   - Remaining top-level non-home pages are ordered by sort_order ascending;
//     ties broken by slug ascending so the order is deterministic — the menu
//     must not jitter between renders.

export interface MenuPage {
  slug: string;
  title: string;
  sort_order: number;
  is_home: boolean;
  /** Slug of this page's top-level parent, or null if this page is top-level. */
  parent_slug: string | null;
  /**
   * Which menu a top-level page belongs to (FOOTERNAV): 'header' (a pillar),
   * 'footer' (a footer nav link), or 'private' (published but in no nav). Only
   * meaningful for top-level pages; a child renders under its header parent
   * regardless. Optional in the shape so a payload predating this field (or a
   * child row we don't narrow it onto) reads as a header pillar — the pre-
   * FOOTERNAV default — keeping the header nav unchanged.
   */
  nav_area?: "header" | "footer" | "private";
  /**
   * Page mode (ADR-0029): 'navigation' (renders its own content) or 'module'
   * (mounts an installed module's surface). A 'module' pillar (e.g. /blog,
   * ADR-0039) browses its children in its own body, so buildMenuTree suppresses
   * them from the header dropdown (BLOG-03). Optional in the shape so a payload
   * predating the field reads as 'navigation' — the pre-BLOG-03 behavior, header
   * nav unchanged.
   */
  page_mode?: "navigation" | "module";
}

// A pillar whose children are browsed in its OWN body (not the nav dropdown):
// a module-mode page (page_mode='module', ADR-0039). Its surface (the module
// index, e.g. the blog index) is where the children are found, so listing them in
// the header would be the "navigation clutter" John called out (BLOG-03). A
// missing page_mode reads as 'navigation' → NOT suppressed, so ordinary pillars
// keep their two-level dropdown (ADR-0032) exactly as shipped.
export function childNavSuppressed(pillar: MenuPage): boolean {
  return pillar.page_mode === "module";
}

// Deterministic sibling order: sort_order ascending, slug ascending as the
// tiebreaker so the menu never jitters between renders.
function byOrderThenSlug(a: MenuPage, b: MenuPage): number {
  if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
  return a.slug.localeCompare(b.slug);
}

// A top-level page is a HEADER pillar when it is non-home, parentless, AND its
// nav_area is 'header' (FOOTERNAV). A missing nav_area reads as 'header' so a
// pre-FOOTERNAV payload behaves exactly as before. Footer/private pages are
// top-level too, so this predicate is what keeps them OUT of the header.
function isHeaderPillar(p: MenuPage): boolean {
  return !p.is_home && p.parent_slug == null && (p.nav_area ?? "header") === "header";
}

export function buildMenu(pages: readonly MenuPage[]): MenuPage[] {
  return pages.filter(isHeaderPillar).slice().sort(byOrderThenSlug);
}

/**
 * The FOOTER nav (FOOTERNAV): the flat, ordered list of top-level pages the
 * operator placed in the footer (nav_area === 'footer'). Deliberately flat — the
 * footer lists secondary landing pages (privacy, about, …) as simple text links,
 * not a two-level tree. Home and header/private pages are excluded; ordering is
 * the same deterministic sort_order-then-slug the header uses.
 */
export function buildFooterMenu(pages: readonly MenuPage[]): MenuChild[] {
  return pages
    .filter((p) => !p.is_home && p.parent_slug == null && p.nav_area === "footer")
    .slice()
    .sort(byOrderThenSlug)
    .map((p) => ({ slug: p.slug, title: p.title }));
}

/** A child page under a pillar, in the shape the nav dropdown needs. */
export interface MenuChild {
  slug: string;
  title: string;
}

/** A top-level nav item plus its (possibly empty) children — the nav tree. */
export interface MenuNode {
  slug: string;
  title: string;
  children: MenuChild[];
}

// buildMenuTree extends the top-nav policy to two levels (UPM-03 / ADR-0010):
// top-level non-home pages, each carrying its children (ordered). A pillar with
// children renders as a hover/focus dropdown on desktop and an expanded outline
// on mobile (app.scss); a plain top-level page renders as a single link. Home is
// still excluded — the site-name link is the home link.
export function buildMenuTree(pages: readonly MenuPage[]): MenuNode[] {
  const topLevel = pages.filter(isHeaderPillar).slice().sort(byOrderThenSlug);
  return topLevel.map((pillar) => ({
    slug: pillar.slug,
    title: pillar.title,
    // A module pillar (ADR-0039) suppresses its children from the dropdown — they
    // are browsed in its body (BLOG-03). The empty children array makes SiteNav
    // render it as a plain link on BOTH desktop and mobile (no dropdown / no
    // accordion) with no component change — the suppression lives here, once.
    children: childNavSuppressed(pillar)
      ? []
      : pages
          .filter((c) => c.parent_slug === pillar.slug)
          .slice()
          .sort(byOrderThenSlug)
          .map((c) => ({ slug: c.slug, title: c.title })),
  }));
}
