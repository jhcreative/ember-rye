// The editor's version guard as a pure machine (BACKLOG-0456; the v1.1.3 cold review's #1, #5).
//
// `usePageVersionGuard` used to keep this bookkeeping in refs spread over callbacks and effects,
// and two of its paths were wrong in ways only a sequence shows: a first publish that renamed the
// post froze every later save, and a loader re-run during our own save latched "page changed" on
// a solo editor. So the bookkeeping is one function of (state, event) → (state, actions), replayed
// by vitest event by event, and the hook only carries out the actions (send, check, latch, keep).
//
// Versions are the backend's `updated_at` strings (see page-changed.ts for why they are not parsed
// for equality).

import type { SaveAnswer } from "./usePageVersionGuard";
import { checkStillApplies, loadedIsNewer, needsIdleCheck, pageMoved } from "./page-changed";

export interface Pending<V, S> {
  values: V;
  status?: S;
}

export interface GuardState<V, S> {
  slug: string;
  /** The version the next PUT is based on. */
  base: string;
  /** The loader version last seen (null before the first `loaded`). */
  seenLoaded: string | null;
  /** The sequence number of the PUT that is out and unanswered, or null. Numbered so an answer
   *  (or its absence) is matched to the save it belongs to (second cold review #2, #3). */
  inFlight: number | null;
  /** The last sequence number handed out. */
  seq: number;
  /** A version check is out; `checkBase` is the base it was asked against. */
  checking: boolean;
  checkBase: string | null;
  /** The save asked for while a write or a check was out. */
  queued: Pending<V, S> | null;
  /** Latched: the page moved under this tab (AC-2). */
  changed: boolean;
  lastContact: number;
}

export type GuardEvent<V, S> =
  | { type: "schedule"; values: V; status?: S; now: number }
  | { type: "focus" }
  | { type: "checked"; current: string | null; now: number }
  | { type: "settled"; answer: SaveAnswer; seq: number; now: number }
  | { type: "lost"; seq: number; now: number }
  | { type: "renamed"; from: string; slug: string; base: string }
  | { type: "flush"; now: number }
  | { type: "loaded"; slug: string; loaded: string; now: number; base?: string }
  | { type: "latch" };

export type GuardAction<V, S> =
  | { type: "send"; values: V; status?: S; base: string; seq: number }
  | { type: "check" }
  | { type: "latch" }
  | { type: "keep"; values: V };

type Step<V, S> = { state: GuardState<V, S>; actions: GuardAction<V, S>[] };

export function initialGuard<V, S>(slug: string, loaded: string): GuardState<V, S> {
  return {
    slug,
    base: loaded,
    seenLoaded: null,
    inFlight: null,
    seq: 0,
    checking: false,
    checkBase: null,
    queued: null,
    changed: false,
    lastContact: 0,
  };
}

function latch<V, S>(state: GuardState<V, S>): Step<V, S> {
  if (state.changed) return { state: { ...state, queued: null }, actions: [] };
  return { state: { ...state, changed: true, queued: null }, actions: [{ type: "latch" }] };
}

/** Send the waiting save, if nothing is out. */
function flush<V, S>(state: GuardState<V, S>, now: number): Step<V, S> {
  const q = state.queued;
  if (!q || state.inFlight !== null || state.checking || state.changed) return { state, actions: [] };
  return schedule({ ...state, queued: null }, q.values, q.status, now);
}

function schedule<V, S>(state: GuardState<V, S>, values: V, status: S | undefined, now: number): Step<V, S> {
  // Latched: nothing goes out on a stale base; the edit becomes the kept change.
  if (state.changed) return { state, actions: [{ type: "keep", values }] };
  if (state.inFlight !== null || state.checking) {
    // A Publish that waits behind an autosave keeps its status flip.
    return { state: { ...state, queued: { values, status: status ?? state.queued?.status } }, actions: [] };
  }
  // AC-3: the first save after a minute without contact checks first.
  if (needsIdleCheck(state.lastContact, now)) {
    return {
      state: { ...state, queued: { values, status }, checking: true, checkBase: state.base },
      actions: [{ type: "check" }],
    };
  }
  const seq = state.seq + 1;
  return {
    state: { ...state, inFlight: seq, seq, lastContact: now },
    actions: [{ type: "send", values, status, base: state.base, seq }],
  };
}

export function step<V, S>(state: GuardState<V, S>, event: GuardEvent<V, S>): Step<V, S> {
  switch (event.type) {
    case "schedule":
      return schedule(state, event.values, event.status, event.now);

    case "focus":
      if (state.changed || state.inFlight !== null || state.checking) return { state, actions: [] };
      return { state: { ...state, checking: true, checkBase: state.base }, actions: [{ type: "check" }] };

    case "checked": {
      // Contact is stamped either way: a failed check is followed by the save itself, which the
      // server still guards, and not stamping it would re-check before every save while offline.
      const askedAgainst = state.checkBase ?? state.base;
      const next = { ...state, checking: false, checkBase: null, lastContact: event.now };
      const applies = checkStillApplies(askedAgainst, state.base, state.inFlight !== null);
      if (applies && pageMoved(askedAgainst, event.current)) return latch(next);
      return flush(next, event.now);
    }

    case "settled": {
      // Only the answer to the save that is out clears the flag: a late answer to an older one
      // (after a `lost`, below) must not free a newer write still in flight.
      const next = { ...state, inFlight: state.inFlight === event.seq ? null : state.inFlight };
      if (event.answer.code === "PAGE_CHANGED") return latch(next);
      if (event.answer.error === null) {
        next.lastContact = event.now;
        // The base only moves FORWARD. A late answer older than the base (our autosave
        // answering after a Rename moved the page to a new address and version) would put
        // the base back, and the next save would be refused against our own rename.
        const stamp = event.answer.updated_at;
        if (stamp && loadedIsNewer(stamp, next.base)) next.base = stamp;
      }
      // The caller flushes after its own settle bookkeeping (`flush`): sending here would
      // overwrite what the caller is about to read as "the save that just landed".
      return { state: next, actions: [] };
    }

    case "lost": {
      // The fetcher went idle with no answer. Since the save action answers a rename with data
      // (third cold review), the one cause left is the 401 path: the action throws the login
      // redirect, and React Router drops a fetcher redirect when a GET navigation started
      // during the PUT. Whether the write landed is unknown, so free the flag (or every later
      // save queues forever) and ask the server: the check goes through `workbenchFetch`,
      // whose 401 is the logout this lost redirect meant. Matched by sequence number, so a
      // signal about an older send can never free one sent in the same tick.
      if (state.inFlight !== event.seq) return { state, actions: [] };
      const next = { ...state, inFlight: null, checking: true, checkBase: state.base };
      return { state: next, actions: [{ type: "check" }] };
    }

    case "renamed": {
      // Our own save moved the page to a new address (a post's first publish, BACKLOG-0253) and
      // answered its version: the guard follows, on that version. `seenLoaded` is that version
      // too, so the new address's loader bringing it back is quiet, and only a NEWER one (some
      // other write in between) is a move. Never the stored per-slug base of an earlier visit
      // (third cold review #3): this is a live session, not a mount.
      //
      // Only from where the guard IS (fourth cold review #1): a save sent to an address the
      // guard has since left (a Rename landed first) answers for a page that is no longer
      // there, and following it would walk the editor back to a dead slug. And never backward.
      if (event.from !== state.slug) return { state, actions: [] };
      const base = loadedIsNewer(event.base, state.base) ? event.base : state.base;
      return { state: { ...state, slug: event.slug, base, seenLoaded: base }, actions: [] };
    }

    case "flush":
      return flush(state, event.now);

    case "loaded": {
      if (state.seenLoaded === event.loaded && state.slug === event.slug) return { state, actions: [] };
      if (state.seenLoaded === null || state.slug !== event.slug) {
        // A fresh mount, or a NEW page address our save did not announce (a Rename, on its own
        // fetcher): the loader's version is the base. A new address is NOT the answer to a PUT
        // in flight: our autosave may still be out (second review #2), and it answers itself.
        const next: GuardState<V, S> = {
          ...state,
          slug: event.slug,
          base: event.base ?? event.loaded,
          seenLoaded: event.loaded,
          lastContact: event.now,
        };
        return flush(next, event.now);
      }
      const next = { ...state, seenLoaded: event.loaded };
      // A re-run of the loader on the SAME page (a media attach/detach revalidates; our own PUT
      // does not). While our own PUT is out, the version it brings may be our OWN new stamp,
      // arrived before our answer: not a move (cold review #5). The server still refuses our
      // write if someone else's landed first, so skipping here loses nothing.
      if (state.inFlight !== null) return { state: next, actions: [] };
      // Only a NEWER version is someone else's write. An older one is a revalidation that
      // started before our last save landed and answered after it.
      if (pageMoved(state.base, event.loaded) && loadedIsNewer(event.loaded, state.base)) return latch(next);
      return { state: next, actions: [] };
    }

    case "latch":
      return latch(state);
  }
}

/**
 * Is a save still pending as the editor unmounts (BACKLOG-0460)? A write in flight, or a save
 * queued behind it (save-on-leave queues behind a first publish). The fetcher dies with the
 * component, so its answer, and the queued save, would be lost: the editor keeps the edit.
 */
export function pendingAtLeave<V, S>(state: GuardState<V, S>): boolean {
  return state.inFlight !== null || state.queued !== null;
}

const isLogin = (pathname: string | null): boolean =>
  pathname !== null && (pathname === "/login" || pathname.startsWith("/login/"));

/**
 * Does the 0460 leave keeper keep the edit as this editor unmounts? Only when a save is out
 * (pendingAtLeave), the form holds unsaved work, and:
 *
 * - The leave is NOT the session expiring (cold review #4; Angela: the 401 floor stays,
 *   AC-FORMS01.14). A save's 401 makes the action throw the login redirect; the form's
 *   persistKey draft must stay where it is so re-auth restores it unasked, as before. The signal
 *   is the address being left FOR: React Router writes history before it commits the new
 *   route, so `current` (window.location) already reads /login when the editor unmounts, and
 *   `pending` (the navigation in progress) covers the commit not having happened yet. The
 *   client-side session marker (`sessionIsExpired`, `expired`) is checked too, for a 401 seen by
 *   a browser fetch; on its own it is not enough, because the action's 401 happens on the
 *   server and never sets it.
 * - No kept change is on offer (cold review #6): the author has not chosen about it yet, and
 *   overwriting it would lose it without a word. The live edit still rides its autosave.
 */
export function keepAtLeave<V, S>(
  state: GuardState<V, S>,
  o: { dirty: boolean; offering: boolean; current: string; pending: string | null; expired: boolean },
): boolean {
  if (!pendingAtLeave(state) || !o.dirty || o.offering) return false;
  return !(o.expired || isLogin(o.current) || isLogin(o.pending));
}
