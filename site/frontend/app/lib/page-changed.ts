// A stale editor tab must not save over newer content without a word (BACKLOG-0456).
//
// On rockstarblends.com (2026-10-22) a Workbench tab loaded before a scripted write saved its
// whole `blocks` list (one gallery) over twelve newer blocks, under a 200. The server now
// refuses a PUT based on an older version (409 PAGE_CHANGED, AC-1); this module is the
// editor's half: the one line it shows, where the author's edit is kept, and the early check
// an open tab runs when it regains focus or wakes from idle (AC-2, AC-3).
//
// Versions are the page's `updated_at` STRINGS, exactly as the backend serialised them (a GET,
// a PUT response, a 409's details). They are compared as strings, never parsed: every string
// here comes from one serialiser, and `Date` keeps milliseconds where Postgres keeps
// microseconds, so parsing could call two different versions equal.
//
// Pure functions plus two thin storage/fetch seams: vitest runs node-only in this tree (no
// component tooling), so everything the editor decides is decided here, where it is tested.

import { dropDraft, keepDraft, peekDraft, workbenchFetch } from "./session-expired";

/** AC-2's line, verbatim. Shown once, in place, until the author reloads. */
export const PAGE_CHANGED_LINE =
  "This page changed since you opened it. Reload to see the newer version. Your change is kept.";

/** After the reload: the kept change is offered, never restored unasked (AC-2). */
export const KEPT_CHANGE_LINE = "You have a change to this page that wasn't saved.";

/** AC-3: a save after this long without hearing the page's version checks it first. */
export const IDLE_RECHECK_MS = 60_000;

/** The 409 envelope's current version when it is PAGE_CHANGED, else null. */
export function pageChangedOf(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return null;
  const error = (body as { error?: { code?: unknown; details?: { current_updated_at?: unknown } } })
    .error;
  if (error?.code !== "PAGE_CHANGED") return null;
  const current = error.details?.current_updated_at;
  return typeof current === "string" ? current : null;
}

/** Has the page moved past the version this tab is based on? An unknown reading (null: the
 *  check could not reach the server) is NOT a move: a network blip must never lock an editor,
 *  and the server's own check still guards the save. */
export function pageMoved(base: string, current: string | null): boolean {
  return current !== null && current !== base;
}

/** AC-3: does this save need a version check first? True after IDLE_RECHECK_MS without
 *  contact (the load, a save's answer, or an earlier check). */
export function needsIdleCheck(lastContactAt: number, now: number): boolean {
  return now - lastContactAt >= IDLE_RECHECK_MS;
}

/**
 * May a finished check's answer be acted on? Only if nothing of OURS happened while it was in
 * flight. A check that started before our own save and answers after it carries the old
 * stamp, which is not the new base: acting on it would tell a solo author their own save
 * was someone else's.
 */
export function checkStillApplies(baseAtStart: string, baseNow: string, saving: boolean): boolean {
  return !saving && baseAtStart === baseNow;
}

/**
 * Is `loaded` a LATER version than `base`? For ordering only, never for equality (pageMoved
 * is the equality). `Date` keeps milliseconds, so two stamps inside one millisecond compare
 * equal here: that unknown counts as newer, the safe side (the author is told, nothing lost).
 */
export function loadedIsNewer(loaded: string, base: string): boolean {
  const l = Date.parse(loaded);
  const b = Date.parse(base);
  if (Number.isNaN(l) || Number.isNaN(b)) return true;
  return l >= b;
}

/** The backend address of a page, as the browser reaches it (the editor's write target). */
export function pageApiPath(slug: string, parent: string | null): string {
  const s = encodeURIComponent(slug);
  return parent ? `/api/pages/${encodeURIComponent(parent)}/${s}` : `/api/pages/${s}`;
}

/** Ask the server for the page's current version (AC-3). Null on ANY failure: see `pageMoved`.
 *  `?preview=1` so a draft page answers for its signed-in editor instead of 404ing. */
export async function fetchPageVersion(
  slug: string,
  parent: string | null,
  fetchImpl: (input: string, init?: RequestInit) => Promise<Response> = workbenchFetch,
): Promise<string | null> {
  try {
    const res = await fetchImpl(`${pageApiPath(slug, parent)}?preview=1`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { updated_at?: unknown };
    return typeof body.updated_at === "string" ? body.updated_at : null;
  } catch {
    return null;
  }
}

// ── The kept change ─────────────────────────────────────────────────────────────────────
// Same keeper as the 401 bounce (session-expired.ts, `tlr:draft:` in sessionStorage), under
// keys of our own. Kept apart from the form's `persistKey` slot on purpose: that slot is
// restored UNASKED on mount, and an unasked restore followed by an autosave on the fresh base
// would write the old copy over the newer page, which is the defect again.

// Keyed by the page's ID, not its slug (BACKLOG-0460): a kept change must be found again after
// the page changes address (a post's first publish, a Rename), including when the editor that
// kept it unmounted before it could hear the new slug. The slug key is the one used before
// 0460; it is still read, and dropped, so a change kept under it is not stranded.
const keptKey = (pageId: string): string => `page-changed:${pageId}`;
const baseKey = (slug: string): string => `editor-base:${slug}`;

export function keepChangedDraft<T>(pageId: string, values: T): void {
  keepDraft(keptKey(pageId), values);
}
export function keptChangedDraft<T>(pageId: string, slug: string): T | null {
  return peekDraft<T>(keptKey(pageId)) ?? peekDraft<T>(keptKey(slug));
}
export function dropChangedDraft(pageId: string, slug: string): void {
  dropDraft(keptKey(pageId));
  dropDraft(keptKey(slug));
}

/** Two form values that are the same content, whatever their keys' order. A change kept when
 *  the editor unmounted mid-save that the server has since saved anyway is not offered.
 *
 *  BACKLOG-0462 AC-2: compared in the shape the save PRODUCES. The save cleans what it sends
 *  (`landSave`'s `clean`: incomplete feed rows go), so a kept copy still holding a blank row
 *  never equals the page the server stored, and the next open said "You have a change to this
 *  page that wasn't saved." about a change that was. Pass the same `clean` the save uses. */
export function sameDraft<T>(a: T, b: T, clean: (v: T) => T = (v) => v): boolean {
  const shaped = (v: T): unknown => {
    try {
      return clean(v);
    } catch {
      return v; // a kept copy from an older shape: compared as it is
    }
  };
  const stable = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(stable)
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.keys(v as Record<string, unknown>)
              .sort()
              .map((k) => [k, stable((v as Record<string, unknown>)[k])]),
          )
        : v;
  return JSON.stringify(stable(shaped(a))) === JSON.stringify(stable(shaped(b)));
}

/** Remember the version the form's persisted (401-bounce) draft was written against. */
export function keepDraftBase(slug: string, base: string): void {
  keepDraft(baseKey(slug), base);
}

/**
 * The base for a freshly mounted editor. A form that restores its 401-bounce draft holds
 * content composed against the version it was LOADED with, not the one this load fetched;
 * basing it on the new one would let its first autosave overwrite whatever changed while
 * the author was signing in. With the old base, that save is refused and the author is told.
 */
export function mountBase(loaded: string, restoringPersistedDraft: boolean, keptBase: string | null): string {
  return restoringPersistedDraft && keptBase ? keptBase : loaded;
}

export function keptDraftBase(slug: string): string | null {
  return peekDraft<string>(baseKey(slug));
}

/**
 * The editor's own save moved the page from `from` to `to` in a live session (a post's first
 * publish, or a Rename). The form's persisted draft (`editor:<slug>`, useForm's persistKey)
 * follows, so an edit typed while the save was out survives a reload at the new address. A
 * draft already sitting at the new address is from an earlier visit and is dropped: useForm
 * restores that slot unasked. The old address's base is dropped; the caller records the new one.
 */
export function moveEditorDraft(from: string, to: string): void {
  try {
    const store = window.sessionStorage;
    const persisted = store.getItem(`editor:${from}`);
    store.removeItem(`editor:${from}`);
    if (persisted === null) store.removeItem(`editor:${to}`);
    else store.setItem(`editor:${to}`, persisted);
  } catch {
    // Storage unavailable: nothing was persisted either.
  }
  dropDraft(baseKey(from));
}
