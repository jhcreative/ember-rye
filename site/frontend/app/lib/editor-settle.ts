// What the page editor's save fetcher going idle means, the settle step that re-baselines the
// form after a save lands, and the address the editor follows a renaming save to (second and
// third cold reviews; BACKLOG-0456 × BACKLOG-0253).
//
// Out of routes/workbench.$slug.tsx (at its source-length ceiling, BACKLOG-0233) so vitest
// reaches it. Every save is numbered (the guard's `seq`) and the action echoes the number, so an
// idle fetcher is read against the save it carried, not against whatever data it holds.
//
// The save action no longer redirects when a post's first publish changes its slug: React
// Router drops a fetcher redirect whenever a GET navigation starts during the PUT (a tab click),
// and the editor then saved to the dead placeholder address. It answers data with the new slug;
// the editor lands the save like any other and navigates itself (third cold review #1).

import { settleSave } from "./autosave-settle";

/**
 * - `wait`: still busy, or this send was already handled.
 * - `answer`: the action answered this send.
 * - `lost`: no answer. With renames answered as data, the one cause left is the 401 path (the
 *   action throws the login redirect, which a navigation during the PUT can make React Router
 *   drop). Whether the write landed is unknown: the guard asks, and that check's 401 logs out.
 */
export type SettleKind = "wait" | "answer" | "lost";

export function settleKind(o: {
  idle: boolean;
  sentSeq: number;
  handledSeq: number;
  answerSeq: number | undefined;
}): SettleKind {
  if (!o.idle || o.sentSeq === o.handledSeq) return "wait";
  return o.answerSeq === o.sentSeq ? "answer" : "lost";
}

/** The editor's address for `slug`, as the URL and the fetcher's action carry it. */
export function editorPath(slug: string): string {
  return `/workbench/${encodeURIComponent(slug)}`;
}

/**
 * Where the editor goes when its own save moved the page from `from` to `to`: the same tab
 * (`/content`, `/media`, …) and query at the new address. Null when the path is not this
 * editor's (the author has already gone elsewhere): their navigation stands. Slugs are
 * compared and written URL-encoded, the form the address and the fetcher action carry.
 */
export function addressAfterRename(pathname: string, search: string, from: string, to: string): string | null {
  const prefix = editorPath(from);
  if (pathname !== prefix && !pathname.startsWith(`${prefix}/`)) return null;
  return `${editorPath(to)}${pathname.slice(prefix.length)}${search}`;
}

/**
 * The address to follow a rename to, or null to leave the author where they are going. The URL
 * changes only when a navigation COMMITS, so a navigation the author started after the save
 * answered (a tab click, a link out) is read from React Router's pending navigation: a tab of
 * this editor is mapped to the new slug, anything outside it is theirs (fourth cold review #3),
 * and one already at the new address needs nothing.
 */
export function followAfterRename(
  current: { pathname: string; search: string },
  pending: { pathname: string; search: string } | null,
  from: string,
  to: string,
): string | null {
  const where = pending ?? current;
  return addressAfterRename(where.pathname, where.search, from, to);
}

/**
 * A save landed holding `sent`: make it the form's clean baseline (an edit typed meanwhile
 * stays dirty and goes next, 0285) and the snapshot the next Undo and the 0340 hold compare
 * against. Returns the snapshot it replaced: this save's Undo target.
 *
 * A save that renamed the post lands the same way, with what was SENT: the server holds it.
 */
export function landSave<T extends Record<string, unknown>>(
  form: {
    values: T;
    setValues: (patch: Partial<T>) => void;
    markSaved: (sent: T) => void;
    clearPersisted: () => void;
  },
  sent: T,
  snapshot: { current: T },
  clean?: (values: T) => T,
): T {
  const previous = snapshot.current;
  const settled = settleSave(sent, form.values, clean);
  if (Object.keys(settled.patch).length > 0) form.setValues(settled.patch);
  form.markSaved(settled.baseline);
  if (!settled.pending) form.clearPersisted(); // else the draft holds the unsent edit
  snapshot.current = settled.baseline;
  return previous;
}
