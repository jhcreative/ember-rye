// The only-when-changed fields' base: what the SERVER holds now (v1.1.3 cold review #2).
//
// The byline (BACKLOG-0209) and the Published date (BACKLOG-0454) ride a save only when the
// editor changed them: setting either is editor-tier, and an author's autosave must never 403 on
// a field it did not touch. "Changed" was judged against the LOADER's page, which the editor
// never revalidates after its own PUT, so after one save the base was wrong:
//   - A→B saved, then B→A sent nothing, and the server kept B;
//   - a draft's date set then cleared never sent the null;
//   - a page published this session still read as a draft, so clearing its date sent a null
//     onto a published post (AC-6 forbids that: it silently re-dates the post).
// So the base is the last SAVED state: seeded from the loader, then moved by each save that
// lands, to exactly what that save left on the server. Undo compares against it too, so an
// Undo of a byline change sends the old byline back.

import { useCallback, useEffect, useRef } from "react";

import { bylinePatch } from "./byline-patch";
import { loadedIsNewer } from "./page-changed";
import { localToday, publishedAtPatch, publishedOnOf } from "./published-date";

type Status = "draft" | "published";

export interface SavedFields {
  byline: string;
  publishedOn: string;
  status: Status;
}

export function savedFieldsOf(page: {
  byline?: string | null;
  published_at?: string | null;
  status: Status;
}): SavedFields {
  return { byline: page.byline ?? "", publishedOn: publishedOnOf(page.published_at), status: page.status };
}

/**
 * For one save: the base the action's `bylinePatch` compares against (`byline_initial`), the
 * date fragment, and `after`, what the server holds once this save lands. A field the patch
 * does not send stays as the server had it (an untouched field, or a future day held back).
 */
export function saveFieldPatches(
  values: { byline: string; published_on: string },
  saved: SavedFields,
  status: Status | undefined,
  today: string = localToday(),
  now?: Date,
): { byline_initial: string; published: { published_at?: string | null }; after: SavedFields } {
  const effective = status ?? saved.status;
  const byline = bylinePatch(values.byline, saved.byline);
  const published = publishedAtPatch(values.published_on, saved.publishedOn, effective, today, now);
  return {
    byline_initial: saved.byline,
    published,
    after: {
      byline: "byline" in byline ? (byline.byline ?? "") : saved.byline,
      publishedOn: "published_at" in published ? publishedOnOf(published.published_at) : saved.publishedOn,
      status: effective,
    },
  };
}

/**
 * May this loader answer replace the saved state? On a new address, or before anything of ours
 * has landed, yes. Otherwise only when the loader's version is not older than our last landed
 * save: a revalidation that read before our save landed answers with the old values, and taking
 * them would make the next change back look like no change (second cold review #4). Same
 * ordering rule as the version guard's (`loadedIsNewer`).
 */
export function reseedFrom(prev: { slug: string; landed: string | null }, slug: string, loaded: string): boolean {
  return prev.slug !== slug || prev.landed === null || loadedIsNewer(loaded, prev.landed);
}

/**
 * The editor's saved-state base. `patch` is the only-when-changed fragment for one PUT;
 * `landed` moves the base once that PUT's success comes back. Reseeded from the loader when it
 * answers again (a new address after a first publish, or a revalidation), unless that answer
 * is older than our last landed save (`reseedFrom`).
 */
export function useSavedFields(page: {
  slug: string;
  updated_at: string;
  byline?: string | null;
  published_at?: string | null;
  status: Status;
}) {
  const { slug, updated_at, byline, published_at, status } = page;
  const savedRef = useRef(savedFieldsOf(page));
  const sentRef = useRef(savedRef.current);
  const seenRef = useRef<{ slug: string; landed: string | null }>({ slug, landed: null });
  useEffect(() => {
    if (!reseedFrom(seenRef.current, slug, updated_at)) return;
    seenRef.current = { slug, landed: seenRef.current.slug === slug ? seenRef.current.landed : null };
    savedRef.current = savedFieldsOf({ byline, published_at, status });
  }, [slug, updated_at, byline, published_at, status]);
  const patch = useCallback((values: { byline: string; published_on: string }, next?: Status) => {
    const r = saveFieldPatches(values, savedRef.current, next, localToday(), new Date());
    sentRef.current = r.after;
    return { byline_initial: r.byline_initial, ...r.published };
  }, []);
  /** The save landed; `stamp` is the version it produced (absent on a redirect). */
  const landed = useCallback((stamp?: string) => {
    savedRef.current = sentRef.current;
    if (stamp) seenRef.current = { ...seenRef.current, landed: stamp };
  }, []);
  return { patch, landed };
}
