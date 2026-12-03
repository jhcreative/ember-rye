/**
 * Is a feed row complete enough to persist? (PQ-21, at the save boundary.)
 *
 * Extracted from `routes/workbench.$slug.tsx` so it can be TESTED. It used to be an inline
 * predicate in the save handler, which is not reachable from vitest (node-only, `.test.ts`
 * only — no component tooling in this app), so nothing gated it and it was wrong for a
 * month without a single red run.
 *
 * ## The bug this exists to stop recurring
 *
 * The predicate knew two kinds — `static`, and everything-else-needs-a-`url`. The mapper
 * beside it (`feedRowToBinding`) knew three. A **module** feed has no `url` and never will:
 * its items come from an in-process provider the module registered, with no outbound fetch
 * at all (FEEDS-03d, ADR-0034 §3). So every module binding failed the `url` test and was
 * dropped **on every save**, silently — a filter cannot 422.
 *
 * What the author saw: bind the Providers feed to a page, drop a Feed block on it, save.
 * The binding is gone; the block is not (blocks are not pruned here). The page now holds a
 * reference to a binding that no longer exists, so it renders honest-empty forever and
 * `/api/feeds/data` 404s for the same reason. Found on bih-4's `/mental-health`,
 * 2026-08-10 (John).
 *
 * `FeedRow` is a FLAT type — `url: string` exists on every row and is `""` for static and
 * module — so the old check silently returned false rather than throwing. Its own comment
 * read `url; // rss; "" for static/module`. The type documented the trap and the predicate
 * walked into it.
 *
 * ## The rule
 *
 * This predicate and `feedRowToBinding` enumerate the SAME union and must be extended
 * together. A new feed kind adds a branch to both, or it saves as nothing.
 */

/** The structural minimum this predicate needs. `FeedRow` satisfies it by shape, so this
 *  module never imports from a route (which would make lib depend on the page tree). */
export type FeedCompletenessRow = {
  name: string;
  kind: string;
  url: string;
  records: readonly unknown[];
  module_key: string;
  feed_ref: string;
};

export function isCompleteFeedRow(f: FeedCompletenessRow): boolean {
  // Every kind needs a name: it is the token a Feed block references (`feed_name`), so a
  // nameless binding is unaddressable whatever else it carries.
  if (f.name.trim().length === 0) return false;

  // A static feed IS its records. An empty one is unusable, so it is dropped rather than
  // saved (John, 2026-07-11: no saving unusable entries).
  if (f.kind === "static") return f.records.length > 0;

  // A module feed is addressed by module + declared ref, and carries no url by design.
  if (f.kind === "module")
    return f.module_key.trim().length > 0 && f.feed_ref.trim().length > 0;

  // rss — the one kind that reaches the network, and the only one for which a missing url
  // means "not finished yet".
  return f.url.trim().length > 0;
}
