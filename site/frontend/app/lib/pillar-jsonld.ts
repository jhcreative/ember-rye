// ItemList JSON-LD for a pillar's child card grid (ALBUM-03 AC-ALBUM03.10) — and, since
// BACKLOG-0128, for a MODULE MOUNT's index (/shop, /blog): the same node over the same
// published child projection the module's index renders from, so core describes every
// pillar's list the one way and names no module (ADR-0029/0040).
//
// The Tailor-only win, same as gallery-jsonld: the album index emits valid
// schema.org structured data so an answer engine can enumerate and cite the
// albums under a pillar. Derived from the SAME `children[]` the visible card grid
// renders from (`pillar-slot.ts`), so the human HTML and the machine data CANNOT
// drift (PQ-5 parity, BP-2).
//
// SAFETY: `serializeJsonLd` escapes `<` in the serialized JSON so a child title
// containing `</script>` or `<!--` cannot break out of the <script> element —
// identical guard to gallery-jsonld / feed-jsonld.

import type { ChildLink } from "./pillar-slot";
import { CROP_WIDTHS, croppedSrc } from "./media-url";
import { serializeJsonLd } from "./jsonld/serialize";
import { cropTokenOf, gridAspectOf } from "./grid-aspect";

// Structured data advertises the LARGER allowlisted rendition — a crawler wants the best
// available, not the card-sized one. Taken from the shared allowlist rather than written
// as a literal, which is the whole point of centralising it (Cesar, ALBUM-03 review).
const JSONLD_IMAGE_WIDTH = CROP_WIDTHS[CROP_WIDTHS.length - 1];

interface ListItemNode {
  "@type": "ListItem";
  position: number;
  url: string;
  name: string;
  image?: string;
}

// Absolute URLs when we know the origin (Rich Results prefers absolute); fall back
// to the same-origin relative path. Mirrors gallery-jsonld.mediaUrl.
function abs(path: string, origin: string | null): string {
  return origin ? `${origin}${path}` : path;
}

/**
 * Build the `ItemList` node describing a pillar's children, or `null` when there is
 * nothing to describe.
 *
 * Only PUBLISHED children are listed. On the public render path the backend already
 * excluded drafts (`_to_read(include_drafts=False)`), so this filter is a no-op
 * there — it matters in ADMIN PREVIEW, where the pillar legitimately shows draft
 * children as cards. Structured data describes the *published* site in both cases;
 * we do not want a preview emitting machine claims about pages the public cannot
 * reach. Filtering here rather than upstream keeps the visible grid honest (preview
 * shows what the admin asked to see) while the structured data stays honest too.
 */
export function pillarItemListJsonLd(
  parentSlug: string,
  children: ItemListChild[],
  origin: string | null,
  window?: ItemListWindow,
  cardAspect?: string | null,
): string | null {
  const list = pillarItemList(parentSlug, children, origin, window, cardAspect);
  return list ? serializeJsonLd({ "@context": "https://schema.org", ...list }) : null;
}

/**
 * The same ItemList as a plain node WITHOUT `@context`, for nesting: a pillar's CollectionPage
 * states it as its `mainEntity` (BACKLOG-0500, lib/jsonld/site-nodes.ts). Null as above.
 */
export function pillarItemList(
  parentSlug: string,
  children: ItemListChild[],
  origin: string | null,
  window?: ItemListWindow,
  cardAspect?: string | null,
): Record<string, unknown> | null {
  // BACKLOG-0499 — the image named is the one the card shows: the pillar's own card crop.
  const aspect = gridAspectOf(cardAspect);
  const token = cropTokenOf(aspect); // "4:3" is CARD_CROP_ASPECT itself
  const published = children.filter((c) => c.status === "published");
  if (published.length === 0) return null;
  const first = window?.firstPosition ?? 1;

  const items: ListItemNode[] = published.map((c, i) => {
    const node: ListItemNode = {
      "@type": "ListItem",
      // 1-based, following sort_order — the order the grid renders (schema.org
      // requires position to be the list's own ordering, not an arbitrary id). On a
      // windowed index the positions continue from the window's offset, so page 2 of a
      // blog does not re-number its posts 1..n.
      position: first + i,
      url: abs(
        `/${encodeURIComponent(parentSlug)}/${encodeURIComponent(c.slug)}`,
        origin,
      ),
      name: c.title,
    };
    // Omit `image` entirely for a coverless child. An empty string or null would be
    // a machine-readable claim that the page has a blank image (PQ-5) — the same
    // omit-empty discipline gallery-jsonld applies.
    if (c.cardMediaId) {
      node.image = abs(
        croppedSrc(c.cardMediaId, JSONLD_IMAGE_WIDTH, c.cardFocalX, c.cardFocalY, token),
        origin,
      );
    }
    return node;
  });

  return {
    "@type": "ItemList",
    itemListOrder: "https://schema.org/ItemListOrderAscending",
    // On a windowed index this is the WHOLE list's size, not the page's: the node says how
    // many items the list has and which of them this page carries.
    numberOfItems: window?.total ?? items.length,
    itemListElement: items,
  };
}

/**
 * The slice of a child a ListItem needs. `ChildLink` (a normal pillar's card) satisfies it
 * as-is; a module mount maps its `ModuleChildPage` projection onto it, stamping
 * `status: "published"` because that projection is published-only by construction.
 */
export type ItemListChild = Pick<
  ChildLink,
  "slug" | "title" | "cardMediaId" | "cardFocalX" | "cardFocalY"
> & { status: string };

/** A windowed index's place in its whole list (BLOG-09): where this page's items start,
 *  1-based, and how many items the whole list has. */
export interface ItemListWindow {
  firstPosition: number;
  total: number;
}
