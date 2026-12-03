/**
 * A Feed or Image block can name a binding that no longer resolves. This is the one place
 * that decides whether that is true and what the editor says about it (BACKLOG-0057).
 *
 * WHAT GOES WRONG WITHOUT IT. A Feed block and the binding it references are pruned by
 * different rules, so a block can outlive its binding. `render-page.server.ts` handles that
 * correctly and QUIETLY — `[BLOCKS-02] media block 1: feed "providers" unavailable — honest
 * empty`. Honest-empty is the right render (PQ-5) and stays. But it is a server-side console
 * warning, which means the visitor sees a section missing with no indication anything is
 * wrong, the author sees a block that looks placed and configured, and nobody sees the
 * warning unless they are reading container logs. bih-4's `/mental-health` has been in that
 * state since 2026-08-10.
 *
 * THE PART THAT IS EASY TO GET WRONG, AND THE REASON THIS FILE EXISTS RATHER THAN AN
 * INLINE `find()` IN TWO COMPONENTS. The question "does this resolve?" must be asked of the
 * SAME registry the renderer asks. Since BIND-01 the renderer resolves `feed_name` and
 * `gallery_name` against the SITE registries only — `render-page.server.ts` reads
 * `siteBindings.feeds` / `siteBindings.galleries`, never `page.feeds` / `page.galleries`.
 * The workbench PICKER, meanwhile, offers a merged site ∪ page list, deliberately (a page
 * with no galleries of its own must still see the site's). So the two lists differ, and a
 * page-only binding is offerable and NOT resolvable.
 *
 * A warning computed from the picker's list would therefore stay silent on exactly the
 * blocks that render as nothing. That is BACKLOG-0119's fault wearing a helpful face, and
 * this is its fourth sighting in the same seam (0119, 0124, 0106, this). Callers pass the
 * SITE registry's names, not the merged picker list.
 *
 * The copy lives here too, for the same reason: the stack and the config panel say the same
 * thing in two places, and two string literals in two components drift.
 */

/** Which kind of binding a block names. Both have the identical shape and the identical gap. */
export type BindingKind = "feed" | "gallery";

/** Where the notice is being rendered — the stack has no room for a pointer, the panel does. */
export type NoticeVariant = "stack" | "panel";

/**
 * True when `name` is set and the renderer will NOT be able to resolve it.
 *
 * An EMPTY name is not unresolved — it is unconfigured, which is a different state with a
 * different (existing) empty message. Warning "no feed named ''" on a freshly added block
 * would make the notice noise, and a notice that cries wolf is one nobody reads.
 */
export function isUnresolvedBinding(
  name: string | null | undefined,
  resolvableNames: readonly string[],
): boolean {
  const trimmed = (name ?? "").trim();
  if (trimmed.length === 0) return false;
  return !resolvableNames.includes(trimmed);
}

/**
 * What the editor says about an unresolved binding.
 *
 * Voice: sentence case, name the thing, then point at the fix, then offer the in-place
 * alternative. It matches the house pattern already in the editor ("No tags yet. Create tags
 * on the Pages screen.") in shape and register. No alarm word and no blame — the author did
 * nothing wrong, and something fixable in two clicks is not an emergency (BP-4: the pointer
 * presupposes the fix is easy, and the second clause returns agency rather than instructing).
 *
 * "on this site" for BOTH kinds, which corrects the scope word in BACKLOG-0057's own copy
 * spec. That spec said "on this page" for feeds, on the ticket's premise that feeds are
 * per-page (`pages.feeds`). BIND-01 superseded that premise: the renderer resolves feeds
 * from the site registry exactly as it does galleries. Saying "on this page" about a feed
 * would send an author to a tab that cannot fix it.
 *
 * Rendered in the utility face at weight 300 (PQ-20). These are informational, not errors:
 * an orphaned binding is a state, not something that failed.
 */
export function unresolvedBindingMessage(
  kind: BindingKind,
  name: string,
  variant: NoticeVariant,
): string {
  const noun = kind === "feed" ? "feed" : "gallery";
  const head = `No ${noun} named “${name.trim()}” on this site.`;
  if (variant === "stack") return head;
  const where =
    kind === "feed"
      ? "Add it in the site-wide Feeds settings, or choose a different feed."
      : "Add it in the site galleries, or choose a different gallery.";
  return `${head} ${where}`;
}
