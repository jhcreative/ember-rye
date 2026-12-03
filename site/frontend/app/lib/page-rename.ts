// Pure helpers for the page-rename affordance (RENAME-01) — kept out of the route
// component so they are reachable by this tree's node-only vitest (no component-render
// tooling here — see reference_no_component_test_tooling). Nothing here touches the DOM
// or the network; the route wires these into the fetcher + the preview copy.

import { isReservedSlug, slugError, titleToSlug } from "./reserved-slugs";

/** A page's public URL path from its (unchanging, for a rename) parent + its slug.
 *  Mirrors the backend's `_full_path` (routers/pages.py) verbatim — the rename
 *  preview must never show a path the backend would compute differently. */
export function pageFullPath(parentSlug: string | null, slug: string): string {
  return parentSlug ? `/${parentSlug}/${slug}` : `/${slug}`;
}

/** The rename endpoint for a page, given its CURRENT parent — a rename never moves a
 *  page between sibling groups (PageRenameRequest). Mirrors the two backend routes:
 *  `POST /api/pages/{slug}/rename` (top-level) and
 *  `POST /api/pages/{parent_slug}/{child_slug}/rename` (child). */
export function renameEndpoint(parentSlug: string | null, slug: string): string {
  return parentSlug ? `/api/pages/${parentSlug}/${slug}/rename` : `/api/pages/${slug}/rename`;
}

/** Client-mirror validation for the rename field (RENAME-01) — reuses `slugError`,
 *  the SAME shape+reserved-list rule the create-page slug field already enforces
 *  (`PageRenameRequest.new_slug` mirrors `PageCreate.slug`'s validator verbatim on
 *  the backend — see schemas/pages.py), plus the one rename-specific rule the
 *  backend also 422s on: renaming a page to its OWN current slug has nothing to
 *  redirect from. Returns an error string, or undefined when the value is
 *  acceptable. The backend re-judges everything here — this is UX only. */
export function renameSlugError(newSlug: string, currentSlug: string): string | undefined {
  if (!newSlug) return "Slug is required.";
  const shapeOrReserved = slugError(newSlug);
  if (shapeOrReserved) return shapeOrReserved;
  if (newSlug === currentSlug) return "Enter a different slug to rename this page.";
  return undefined;
}

// ── BACKLOG-0253 — the address a new post will publish at ────────────────────────────────
//
// `+Post` creates the row before a title exists, as `untitled-post-<suffix>`. The server
// (routers/pages.py `_apply_update`) replaces that placeholder with the title's slug on the
// FIRST publish only. These two helpers let the Address block say so while it is true, so an
// author sees the address follow the title instead of a placeholder presented as settled fact.

/** Mirrors `core/pages.py` GENERATED_POST_SLUG — the slug no author chose. */
const GENERATED_POST_SLUG = /^untitled-post-[a-z0-9]{1,12}$/;

export function isGeneratedPostSlug(slug: string): boolean {
  return GENERATED_POST_SLUG.test(slug);
}

/** What the Address block should add under the current address, or null when nothing:
 *  - a never-published post on the placeholder: where it will publish (the title's slug), or
 *    that it needs a title first;
 *  - a post already public on the placeholder: that the address does not describe it, and that
 *    Rename leaves a redirect (the server never moves a published address silently).
 *  The server re-judges clashes (it may add `-2`), so the preview names the base slug. */
export function addressNote(args: {
  slug: string;
  title: string;
  publishedAt: string | null | undefined;
  parentSlug: string | null;
}): string | null {
  if (!isGeneratedPostSlug(args.slug)) return null;
  if (args.publishedAt) {
    return "Rename to fix this address. The old one redirects.";
  }
  const derived = titleToSlug(args.title);
  if (!derived || derived === "untitled-post" || isReservedSlug(derived)) {
    return "Add a title first, or this placeholder address stays.";
  }
  return `Publishes at ${pageFullPath(args.parentSlug, derived)}. Follows the title until then.`;
}
