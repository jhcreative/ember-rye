// BACKLOG-0203 — which URL is a tag's CANONICAL listing, decided without core naming a module.
//
// THE PROBLEM. A tag's pages are listable at two addresses: core's `/tag/{slug}` hub (every page
// on the site carrying the tag) and a module's own filtered index — the blog's `/blog?tag={slug}`,
// which BACKLOG-0199 AC-5 made indexable and self-canonical. When every page on the hub is a post
// of ONE blog, the two lists are the same posts, twice, and neither named the other. Madi's ruling
// (0199 AC-5): the filtered blog index is the blog's tag collection; the core hub stays for the
// pages no module collects — products, doors, a mixed set.
//
// THE DECISION, as a pure function so it is tested without a server. The hub REDIRECTS (301) to a
// module's collection only when ALL of these hold:
//   - the hub has at least one page (an empty list has no owner to hand it to);
//   - every page is a CHILD — a top-level page is nobody's collection item;
//   - every page has the SAME parent — two pillars' posts on one hub is a mixed hub, and sending
//     it to either pillar would hide the other's pages;
//   - that parent is a module pillar (`parent_module_key`, stated by the backend), and
//   - the installed module DECLARES a tag collection (`ModuleEntry.tagCollectionHref`).
// Anything else — one ordinary page among the posts, a module that collects nothing — keeps the
// hub, which then emits a self-canonical (the route's `meta`). A hub is never redirected to a
// collection that would show FEWER pages than it does; that is what "every" defends against.
//
// Core names no module (ADR-0029 / ADR-0047): it reads a key off the data and a function off the
// registry entry. The module builds the URL, so the `?tag=` spelling lives where the index that
// parses it lives, and core cannot drift from it.
import type { ModuleRegistry } from "../modules/types";

/** The two fields of a `TagPageItem` this decision reads (the rest is the hub's display). */
export interface TagHubPageRef {
  parent_slug: string | null;
  parent_module_key?: string | null;
}

/**
 * The canonical tag-collection URL this hub should 301 to, or `null` when the hub is itself the
 * canonical listing. See the file header for the rule; `registry` is a parameter (not the
 * imported `moduleRegistry`) so the test can hand it any shape.
 */
export function tagCollectionTarget(
  pages: readonly TagHubPageRef[],
  tagSlug: string,
  registry: ModuleRegistry,
): string | null {
  const first = pages[0];
  if (!first?.parent_slug || !first.parent_module_key) return null;
  const { parent_slug: parent, parent_module_key: moduleKey } = first;
  const oneOwner = pages.every(
    (p) => p.parent_slug === parent && p.parent_module_key === moduleKey,
  );
  if (!oneOwner) return null;
  return registry[moduleKey]?.tagCollectionHref?.(parent, tagSlug) ?? null;
}
