// Editor view-model: compose the flat /api/pages list into the tree the
// editor renders (UPM-04 AC-UPM04.01). Pure function of the API shape — no
// fetch, no React. The list endpoint already carries `parent_slug` and
// `sort_order` (AC-UPM01.08), so the tree builds with zero extra requests
// (no client N+1).
//
// Shape the editor needs:
//   - home first (implicit-first, not reorderable),
//   - then top-level pages in sort_order, each with its children indented,
//   - a page with children is flagged a pillar.
//
// Children are grouped by their parent_slug. The backend guarantees the
// one-level rule, so a child never itself has children — we don't recurse.

import type { PageListItem } from "./api.server";

export interface PageNode {
  page: PageListItem;
  /** True when this top-level page has at least one child (a pillar). */
  isPillar: boolean;
  /** Children in sort_order. Empty for a leaf. */
  children: PageListItem[];
}

export interface PageTree {
  /** The single home row, if present. Rendered first, never reorderable. */
  home: PageListItem | null;
  /** Top-level non-home pages in sort_order, each with its children. */
  topLevel: PageNode[];
}

/** One row of the flattened pages table — the tree laid out in grouped order
 *  (home, then each pillar followed by its indented children) plus everything a
 *  row needs: its depth (for indentation), its sibling group order + index (for
 *  reorder), and whether it is home / a pillar. The Table primitive renders these
 *  in order by default (= the grouped view); a column sort flattens them. */
export interface PageTableRow {
  page: PageListItem;
  depth: 0 | 1; // 0 = top-level / home, 1 = child
  parentSlug: string | null; // null for top-level
  groupOrder: string[]; // sibling slugs in display order (reorder payload)
  index: number; // this row's position within its sibling group
  isHome: boolean;
  isPillar: boolean; // ANY top-level non-home page is a pillar (children or not)
  reorderable: boolean; // false for home (it is implicit-first)
  /** How many children this row has. 0 for a child, for home, and for a childless
   *  pillar — so `childCount > 0` is exactly "this row can be collapsed" (BACKLOG-0032). */
  childCount: number;
}

/** A top-level page's menu (FOOTERNAV). A missing nav_area reads as 'header' so a
 *  payload predating the column behaves as before. */
function navAreaOf(page: PageListItem): NavArea {
  return (page.nav_area as NavArea | undefined) ?? "header";
}

/** Flatten a PageTree into SECTIONED table rows (FOOTERNAV): home pinned first, then
 *  the Header pillars each with their indented children, then the flat Footer pages,
 *  then the flat Unlisted (private) pages. Reorder groups are PER SECTION — the up/
 *  down arrows move a page within its own menu; the URL structure decides indent, so
 *  only header pillars nest (site.com/pillar/child), while footer/private pages are
 *  top-level URLs (site.com/privacy) and stay flat. The section HEADERS are drawn by
 *  the Table primitive (sectionOf); this only orders the rows into their groups. */
export function flattenForTable(tree: PageTree): PageTableRow[] {
  const rows: PageTableRow[] = [];
  if (tree.home) {
    rows.push({
      page: tree.home,
      depth: 0,
      parentSlug: null,
      groupOrder: [],
      index: 0,
      isHome: true,
      isPillar: false,
      reorderable: false,
      childCount: 0,
    });
  }

  const inArea = (area: NavArea) => tree.topLevel.filter((n) => navAreaOf(n.page) === area);

  // Header — pillars, each with its children indented beneath it. Reorder group =
  // the header pillar slugs (moving a pillar reorders among pillars only).
  const headerNodes = inArea("header");
  const headerOrder = headerNodes.map((n) => n.page.slug);
  headerNodes.forEach((node, i) => {
    rows.push({
      page: node.page,
      depth: 0,
      parentSlug: null,
      groupOrder: headerOrder,
      index: i,
      isHome: false,
      isPillar: true,
      reorderable: true,
      childCount: node.children.length,
    });
    const childOrder = node.children.map((c) => c.slug);
    node.children.forEach((child, j) => {
      rows.push({
        page: child,
        depth: 1,
        parentSlug: node.page.slug,
        groupOrder: childOrder,
        index: j,
        isHome: false,
        isPillar: false,
        reorderable: true,
        childCount: 0,
      });
    });
  });

  // Footer & Unlisted — flat top-level pages (no indent: their URL is site.com/slug,
  // never /footer/slug). Each is its own reorder group (parent_slug still null, but a
  // SUBSET of the top-level group — the reorder endpoint accepts a subset).
  for (const area of ["footer", "private"] as const) {
    const nodes = inArea(area);
    const order = nodes.map((n) => n.page.slug);
    nodes.forEach((node, i) => {
      rows.push({
        page: node.page,
        depth: 0,
        parentSlug: null,
        groupOrder: order,
        index: i,
        isHome: false,
        isPillar: false,
        reorderable: true,
        childCount: 0,
      });
    });
  }

  return rows;
}

/** Is this row hidden because its pillar is collapsed? (BACKLOG-0032)
 *
 *  Only a CHILD can be hidden, and only by its own parent — footer and private pages are
 *  top-level with no children, so they are never affected, and a pillar itself always shows.
 *
 *  `expanded` is the set of pillar slugs the operator has OPENED. Collapsed is therefore the
 *  DEFAULT rather than a state that has to be written: a site nobody has touched opens
 *  collapsed, which is the whole point — the Bloom dry run put 26 pages, 17 of them children,
 *  on screen at once, contradicting the five-pillar site map the client had just agreed to.
 *
 *  Pure and total so it is unit-testable: this package has no component-test tooling, so
 *  logic left inside the route is reachable only through a browser. */
export function isCollapsedChild(
  row: PageTableRow,
  expanded: ReadonlySet<string>,
): boolean {
  return row.depth === 1 && row.parentSlug != null && !expanded.has(row.parentSlug);
}

/** The page's URL PATH for the Pages list (FOOTERNAV): home is '/', a top-level page
 *  is '/slug', a child is '/parent/slug' — its real two-level URL. Shown in the slug
 *  column so the list reads as the site's address structure, not bare slugs. */
export function pagePath(row: PageTableRow): string {
  if (row.isHome) return "/";
  const prefix = row.parentSlug ? `${row.parentSlug}/` : "";
  return `/${prefix}${row.page.slug}`;
}

/** The Pages-list section a row belongs to, for the Table's sectionOf (FOOTERNAV):
 *  home carries no header (it's pinned above the sections); a child rides its pillar's
 *  Header section; a top-level page's menu is its nav_area. */
export function pagesSectionOf(row: PageTableRow): string | null {
  if (row.isHome) return null;
  if (row.depth === 1) return "Header Navigation";
  const area = navAreaOf(row.page);
  return area === "footer"
    ? "Footer Navigation"
    : area === "private"
      ? "Unlisted"
      : "Header Navigation";
}

function bySortOrder(a: PageListItem, b: PageListItem): number {
  if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
  // Deterministic tiebreak so the tree never jitters between renders.
  return a.slug.localeCompare(b.slug);
}

export function buildPageTree(pages: readonly PageListItem[]): PageTree {
  const home = pages.find((p) => p.is_home) ?? null;

  // Bucket children by parent_slug in one pass.
  const childrenByParent = new Map<string, PageListItem[]>();
  for (const p of pages) {
    if (p.parent_slug) {
      const bucket = childrenByParent.get(p.parent_slug) ?? [];
      bucket.push(p);
      childrenByParent.set(p.parent_slug, bucket);
    }
  }

  const topLevel = pages
    .filter((p) => !p.is_home && p.parent_slug == null)
    .sort(bySortOrder)
    .map((page) => {
      const children = (childrenByParent.get(page.slug) ?? []).slice().sort(bySortOrder);
      return { page, isPillar: children.length > 0, children };
    });

  return { home, topLevel };
}

/** Top-level non-home pages, sorted — the only valid parent options (one-level rule).
 *
 *  A module-mode pillar (page_mode 'module', e.g. /blog per ADR-0039) IS a valid
 *  parent: the blog design's core workflow is authoring child posts UNDER /blog, and
 *  BLOG-03 suppresses those children from the header dropdown precisely because they
 *  exist. Module-mount status governs how the pillar itself renders (its own index,
 *  not authored blocks) — it says nothing about whether the pillar may have children.
 *  Excluding module pillars here (the pre-BLOG behaviour) made /blog impossible to pick
 *  in the Placement select, so a child under it could not be created or kept there
 *  through the editor at all (BLOG-02b: the post had to be published via psql). The
 *  backend already accepts a module pillar as a parent (routers/pages `_resolve_parent_id`),
 *  so the two layers now agree. */
export function parentOptions(pages: readonly PageListItem[]): PageListItem[] {
  return pages
    .filter((p) => !p.is_home && p.parent_slug == null)
    .slice()
    .sort(bySortOrder);
}

// ── Module-admin IA (ADR-0047) ───────────────────────────────────────────────
// A module that owns core pages owns their admin surface: its child pages are
// managed inside the module's console (its pillar tab), NOT in the global page
// tree. Core keys that entirely on ONE generic predicate — "is this page a child
// of a `page_mode='module'` pillar?" — computed from `parent_slug` → the parent's
// `page_mode`. NO module name and NO extension-table name enters core (ADR-0047 §7,
// the ADR-0046 isolation extended to admin). A module supplies only its adminLabel
// and item noun; core never learns which module owns which pillar.

/** The slugs of every module-mode pillar (`page_mode === 'module'`). A page whose
 *  parent is one of these is a module child (see `isModuleChild`). Generic: the only
 *  key is `page_mode`, never a module name. */
export function modulePillarSlugs(pages: readonly PageListItem[]): Set<string> {
  return new Set(
    pages.filter((p) => p.page_mode === "module").map((p) => p.slug),
  );
}

/** ADR-0047 §7 generic predicate: is this page a child of a module-mode pillar?
 *  Such a page stays a real core page — public, routed at `/pillar/slug`, and in
 *  public full-text search — but is HIDDEN from the admin page tree + count and cannot
 *  be created/reparented onto through the generic `+Page` flow (it is managed in its
 *  module's console). `moduleSlugs` is `modulePillarSlugs(pages)`, computed once by the
 *  caller so a whole-tree filter is O(n), not O(n²). */
export function isModuleChild(
  page: PageListItem,
  moduleSlugs: ReadonlySet<string>,
): boolean {
  return page.parent_slug != null && moduleSlugs.has(page.parent_slug);
}

/** The pages the GLOBAL admin tree lists (and counts): every page EXCEPT a module
 *  child (ADR-0047 §1). The module pillar itself stays — it is a real header pillar,
 *  just one whose children live in its console rather than indented here. This is the
 *  ONE seam the Pages tab filters through, so the tree and the page count agree. */
export function visibleAdminPages(
  pages: readonly PageListItem[],
): PageListItem[] {
  const moduleSlugs = modulePillarSlugs(pages);
  return pages.filter((p) => !isModuleChild(p, moduleSlugs));
}

/** Parent options for the generic `+Page` create picker: the top-level pages that may
 *  be a NEW page's parent, EXCLUDING module-mode pillars (ADR-0047 §1). A product/post
 *  cannot be made through the generic flow — the module console's `+Product`/`+Post` is
 *  the only creation path — so a module pillar is never offered here. NB: the 5-pillar
 *  cap is still computed from the full `parentOptions` (a module pillar counts toward
 *  the top-level limit); this only trims the *child-of* choices. */
export function createParentOptions(
  pages: readonly PageListItem[],
): PageListItem[] {
  return parentOptions(pages).filter((p) => p.page_mode !== "module");
}

// ── Placement (FOOTERNAV) ────────────────────────────────────────────────────
// The create/edit "Placement" select is the SINGLE control that decides where a
// page lives. Historically its value WAS a bare parent slug (""=top-level pillar,
// "<slug>"=a child of that pillar). FOOTERNAV keeps that intact and adds two
// menu-placement choices — Footer and Private — to the same select.
//
// One select carries ONE string, but the API contract splits placement across two
// fields: `parent_slug` (null = top-level) and `nav_area` ('header'|'footer'|
// 'private'). So the select's value is a PLACEMENT TOKEN we encode/decode. The two
// new tokens are namespaced `nav:` — slugs match `^[a-z0-9][a-z0-9-]*$` (no colon),
// so a token can never collide with a real pillar slug:
//   • "nav:header"  → a top-level Pillar page   (parent_slug null,   nav_area 'header')
//   • "<pillar>"    → a child of that pillar     (parent_slug '<slug>', nav_area 'header')
//   • "nav:footer"  → a footer-nav page          (parent_slug null,   nav_area 'footer')
//   • "nav:private" → a page in no navigation     (parent_slug null,   nav_area 'private')
export type NavArea = "header" | "footer" | "private";

export const PLACEMENT_PILLAR = "nav:header";
export const PLACEMENT_FOOTER = "nav:footer";
export const PLACEMENT_PRIVATE = "nav:private";

export interface Placement {
  parent_slug: string | null;
  nav_area: NavArea;
}

/** Decode a placement token into the (parent_slug, nav_area) pair the API carries.
 *  "" is treated as the Pillar choice (top-level header) so an unselected-yet-posted
 *  value degrades safely; the form gate makes selection mandatory on create. */
export function decodePlacement(token: string): Placement {
  if (token === PLACEMENT_FOOTER) return { parent_slug: null, nav_area: "footer" };
  if (token === PLACEMENT_PRIVATE) return { parent_slug: null, nav_area: "private" };
  if (token === PLACEMENT_PILLAR || token === "") return { parent_slug: null, nav_area: "header" };
  return { parent_slug: token, nav_area: "header" }; // a pillar slug → a header child
}

/** Encode an existing page's placement back into a select token (the edit seed).
 *  nav_area wins for footer/private; otherwise the parent slug (a child) or the
 *  Pillar token (top-level header). A child's nav_area is inert server-side, so we
 *  key on parent first for the header case. */
export function encodePlacement(parentSlug: string | null, navArea: NavArea): string {
  if (navArea === "footer") return PLACEMENT_FOOTER;
  if (navArea === "private") return PLACEMENT_PRIVATE;
  return parentSlug ? parentSlug : PLACEMENT_PILLAR;
}

/** Options for the placement select: Pillar, then each pillar (a child-of choice),
 *  then Footer + Private. The "Pillar" option is DROPPED at the 5-pillar cap (a new
 *  top-level header page isn't allowed there) — Footer and Private are never capped,
 *  so they always remain. `pillarPages` are the sorted top-level header pages. */
export function placementOptions(
  pillarPages: readonly { slug: string; title: string }[],
  atPillarLimit: boolean,
): { value: string; label: string }[] {
  return [
    ...(atPillarLimit ? [] : [{ value: PLACEMENT_PILLAR, label: "Pillar" }]),
    ...pillarPages.map((p) => ({ value: p.slug, label: p.title })),
    { value: PLACEMENT_FOOTER, label: "Footer" },
    { value: PLACEMENT_PRIVATE, label: "Private" },
  ];
}

/**
 * Move the slug at `index` one step in `direction` within a sibling group,
 * returning the new ordered slug list. Out-of-range moves return the list
 * unchanged (the caller disables the control at the ends, but we stay total).
 */
export function moveInOrder(
  order: readonly string[],
  index: number,
  direction: "up" | "down",
): string[] {
  const target = direction === "up" ? index - 1 : index + 1;
  if (index < 0 || index >= order.length || target < 0 || target >= order.length) {
    return order.slice();
  }
  const next = order.slice();
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}
