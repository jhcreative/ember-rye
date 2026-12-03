// The page editor's version guard (BACKLOG-0456): which version this tab's edits are based on,
// when a save may go, and what happens when the page moved underneath.
//
// Extracted from routes/workbench.$slug.tsx, which is past the source-length limit (BACKLOG-0233),
// and kept as thin as the decisions allow. The bookkeeping (base, write in flight, queue, latch)
// is the pure machine in page-version-machine.ts and the single decisions are page-changed.ts,
// both where vitest reaches them (v1.1.3 cold review: two defects here were sequences only a
// replay shows). What lives here is carrying out the machine's actions and the listeners.
//
// The rules, in one place:
//   - every PUT carries `base()`: the page's `updated_at` as this tab last heard it (the load,
//     then each save's answer), and the server refuses a stale one 409 PAGE_CHANGED (AC-1);
//   - one write at a time, so each PUT is based on the answer to the one before. A second
//     `fetcher.submit` mid-flight only aborts the first CLIENT-side: the server still writes
//     it, its new stamp never reaches us, and the next save would be refused against our own
//     write. A save asked for meanwhile waits in `queued` and goes on the newest base;
//   - once the page has moved (a 409, a focus check, a revalidated loader) the guard LATCHES:
//     nothing more is sent on a stale base, the edit is kept apart from the form's persistKey
//     slot (which restores UNASKED on mount, and would then autosave the old copy over the
//     newer page), and the editor shows its one line (AC-2);
//   - a tab learns early: on regaining focus, and before the first save after a minute
//     without hearing from the server, it asks for the page's version (AC-3).
//
// The machine's state lives in a ref, not React state: the autosave timer, the Undo toast and
// the focus listener run from closures of older renders and must step the CURRENT state.

import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useNavigation } from "react-router";

import { useClaimKeptDrafts } from "./draft-owner";

import type { UseForm } from "../components/forms/useForm";
import {
  dropChangedDraft,
  fetchPageVersion,
  keepChangedDraft,
  keepDraftBase,
  keptChangedDraft,
  keptDraftBase,
  mountBase,
  moveEditorDraft,
  pageMoved,
  sameDraft,
} from "./page-changed";
import { sessionIsExpired } from "./session-expired";
import { followAfterRename } from "./editor-settle";
import { initialGuard, keepAtLeave, step, type GuardEvent, type GuardState } from "./page-version-machine";

/** What the editor's save action answered (the route's ActionResult, the fields read here). */
export interface SaveAnswer {
  error: string | null;
  updated_at?: string;
  code?: "PAGE_CHANGED";
  /** The sequence number of the save this answers (the action echoes `save_seq`). */
  seq?: number;
  /** The page's address after the save: a post's first publish moves it (BACKLOG-0253). */
  slug?: string;
}

export interface PageVersionGuard<V, S> {
  /** The page moved under this tab: show PAGE_CHANGED_LINE. */
  changed: boolean;
  /** A change kept by an earlier refusal, offered after the reload (never restored unasked). */
  keptOffer: V | null;
  /** The version the next PUT is based on. */
  base: () => string;
  /** The address the next PUT goes to. */
  at: () => string;
  /** Our own save, SENT to `from`, moved the page to `to`, answering version `stamp`. */
  renamed: (from: string, to: string, stamp: string) => void;
  /** Send now, after a version check, or after the write in flight — or keep it, if latched. */
  schedule: (values: V, status?: S) => void;
  /** Read a finished save `seq`. True when it was refused as stale: the caller does nothing more. */
  settled: (answer: SaveAnswer, seq: number) => boolean;
  /** Save `seq` ended with no answer at the same address: whether it landed is unknown. */
  lost: (seq: number) => void;
  /** Send the save that waited, if any. The caller runs it after its own settle bookkeeping. */
  flush: () => void;
  restoreKept: () => void;
  discardKept: () => void;
}

export function usePageVersionGuard<V extends Record<string, unknown>, S>({
  pageId,
  slug,
  parent,
  loaded,
  form,
  send,
  clean,
  owner,
}: {
  /** The page's id: what a kept change is filed under, whatever address the page ends up at. */
  pageId: string;
  slug: string;
  parent: string | null;
  /** The page's `updated_at` from the loader. */
  loaded: string;
  form: UseForm<V>;
  /** The actual PUT, numbered `seq`. Called only by the guard, with `base()` read at call time. */
  send: (values: V, status: S | undefined, seq: number) => void;
  /** What the save does to the values it sends (landSave's `clean`). A kept change is compared
   *  in that shape, so a change the server saved is never offered as unsaved (BACKLOG-0462). */
  clean?: (values: V) => V;
  /** The signed-in email. Claims this tab's kept drafts before anything restores or offers one,
   *  so another person's never reach this editor (BACKLOG-0462, draft-owner.ts). */
  owner?: string | null;
}): PageVersionGuard<V, S> {
  useClaimKeptDrafts(owner);
  const [changed, setChanged] = useState(false);
  const [keptOffer, setKeptOffer] = useState<V | null>(null);
  // The navigation in progress (its target is not in the URL until it commits), and whether a
  // kept change is on offer: read from closures that outlive the render (the follow after a
  // rename, the leave keeper below), so through refs.
  const navigation = useNavigation();
  const pendingRef = useRef(navigation.location ?? null);
  const offeringRef = useRef(false);
  useEffect(() => {
    pendingRef.current = navigation.location ?? null;
    offeringRef.current = keptOffer !== null;
  });
  const stateRef = useRef<GuardState<V, S>>(initialGuard<V, S>(slug, loaded));
  const formRef = useRef(form);
  const sendRef = useRef(send);
  const cleanRef = useRef(clean); // read once, on mount: the save's shape does not change
  const parentRef = useRef(parent);
  const dispatchRef = useRef<(event: GuardEvent<V, S>) => void>(() => undefined);
  useEffect(() => {
    formRef.current = form;
    sendRef.current = send;
    parentRef.current = parent;
  });

  // Step the machine, then carry out what it asked for.
  const dispatch = useCallback((event: GuardEvent<V, S>) => {
    const r = step(stateRef.current, event);
    stateRef.current = r.state;
    const at = r.state.slug;
    for (const action of r.actions) {
      if (action.type === "send") {
        sendRef.current(action.values, action.status, action.seq);
      } else if (action.type === "check") {
        void fetchPageVersion(at, parentRef.current).then((current) =>
          dispatchRef.current({ type: "checked", current, now: Date.now() }),
        );
      } else if (action.type === "keep") {
        if (formRef.current.dirty) keepChangedDraft(pageId, action.values);
      } else {
        // latch — keep the edit apart from the persistKey slot, which restores UNASKED on
        // mount (and would then autosave the old copy over the newer page), and say so.
        const f = formRef.current;
        if (f.dirty) keepChangedDraft(pageId, f.values);
        f.clearPersisted();
        setChanged(true);
      }
    }
  }, [pageId]); // stable: the editor is keyed by page id
  useEffect(() => {
    dispatchRef.current = dispatch;
  }, [dispatch]);

  // The loader's version. On mount it sets the base; later ones are checked (the machine's
  // `loaded`). A slug change in a live session is never a mount (third cold review #3): our own
  // renaming save announced itself through `renamed`, and a Rename's new address brings the
  // loader's version. Neither reads the stored per-slug base of an earlier visit.
  useEffect(() => {
    const st = stateRef.current;
    if (st.seenLoaded !== null) {
      if (st.slug !== slug) moveEditorDraft(st.slug, slug); // a Rename, on its own fetcher
      return dispatch({ type: "loaded", slug, loaded, now: Date.now() });
    }
    // This runs after useForm's own restore effect: a restored 401-bounce draft keeps the base
    // it was written against, so its first autosave cannot quietly overwrite a page that moved
    // while the author signed in. A change kept by an earlier refusal is offered, not restored.
    let persisted: string | null = null;
    try {
      persisted = window.sessionStorage.getItem(`editor:${slug}`);
    } catch {
      // Storage unavailable: useForm restored nothing either.
    }
    const base = mountBase(loaded, persisted !== null, keptDraftBase(slug));
    keepDraftBase(slug, base);
    dispatch({ type: "loaded", slug, loaded, base, now: Date.now() });
    if (persisted !== null && pageMoved(base, loaded)) {
      // The restored draft is older than the page: keep it for an asked-for restore, say so.
      try {
        keepChangedDraft(pageId, JSON.parse(persisted) as V);
      } catch {
        // A corrupt draft: useForm ignored it too.
      }
      dispatch({ type: "latch" });
    }
    // A change kept when the editor unmounted mid-save (BACKLOG-0460) that the server saved
    // anyway is the page as loaded: nothing to offer. Compared with the form's seed, the page as
    // loaded (a restored 401 draft arrives a render later).
    const kept = keptChangedDraft<V>(pageId, slug);
    if (kept !== null && sameDraft(kept, formRef.current.values, cleanRef.current)) dropChangedDraft(pageId, slug);
    else setKeptOffer(kept);
  }, [pageId, slug, loaded, dispatch]);

  // BACKLOG-0460: the editor unmounting with a save out (the author left during a post's first
  // publish; save-on-leave queued behind it). The fetcher dies with the component, so neither
  // the queued save nor the answer's new slug is ever read. The edit is kept as a change OFFERED
  // on the next open of this page, at whatever address it ends up (kept by page id), never
  // restored unasked; the persisted slot it would otherwise auto-restore from is cleared. Kept
  // rather than sent on unmount (`keepalive`): a send could land at a dead address or on a stale
  // base, and nothing would be left to say so. Not on the way to /login, and never over a kept
  // change still on offer: see keepAtLeave (the 0460 cold review's #4 and #6).
  useEffect(
    () => () => {
      const f = formRef.current;
      const leave = {
        dirty: f.dirty,
        offering: offeringRef.current,
        current: window.location.pathname,
        pending: pendingRef.current?.pathname ?? null,
        expired: sessionIsExpired(),
      };
      if (!keepAtLeave(stateRef.current, leave)) return;
      keepChangedDraft(pageId, f.values);
      try {
        window.sessionStorage.removeItem(`editor:${stateRef.current.slug}`);
      } catch {
        // Storage unavailable: nothing was persisted either.
      }
    },
    [pageId],
  );

  // AC-3: regaining focus (a tab switch, a window switch, a phone waking) asks the server,
  // so the line shows BEFORE the author types into a stale copy.
  useEffect(() => {
    const check = () => dispatch({ type: "focus" });
    function onVisibility() {
      if (document.visibilityState === "visible") check();
    }
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [dispatch]);

  // While latched, "Your change is kept" stays true for whatever the author types after the
  // line, and the persistKey slot (which useForm re-writes on every change) stays empty.
  const { values, dirty, clearPersisted } = form;
  useEffect(() => {
    if (!changed) return;
    if (dirty) keepChangedDraft(pageId, values);
    clearPersisted();
  }, [changed, dirty, values, pageId, clearPersisted]);

  const schedule = useCallback(
    (v: V, status?: S) => dispatch({ type: "schedule", values: v, status, now: Date.now() }),
    [dispatch],
  );

  const settled = useCallback(
    (answer: SaveAnswer, seq: number): boolean => {
      dispatch({ type: "settled", answer, seq, now: Date.now() });
      if (answer.error === null) keepDraftBase(stateRef.current.slug, stateRef.current.base);
      return answer.code === "PAGE_CHANGED";
    },
    [dispatch],
  );

  const flush = useCallback(() => dispatch({ type: "flush", now: Date.now() }), [dispatch]);
  const lost = useCallback((seq: number) => dispatch({ type: "lost", seq, now: Date.now() }), [dispatch]);

  const restoreKept = useCallback(() => {
    if (!keptOffer) return;
    // The author's choice, on the base this load fetched: their copy replaces the page as it
    // stands now. The editor's 0340 guard still holds a save that would drop a saved block.
    dropChangedDraft(pageId, slug);
    setKeptOffer(null);
    formRef.current.setValues(keptOffer);
  }, [keptOffer, pageId, slug]);

  const discardKept = useCallback(() => {
    dropChangedDraft(pageId, slug);
    setKeptOffer(null);
  }, [pageId, slug]);

  const base = useCallback(() => stateRef.current.base, []);
  /** The page's address as the guard knows it: where the next save goes, even before the
   *  editor's own navigation to a renamed address has finished. */
  const at = useCallback(() => stateRef.current.slug, []);

  // Our own save answered a new address (a post's first publish, BACKLOG-0253): the drafts and
  // the base follow it, on the version the save answered, and so does the editor, on the tab the
  // author is on (a tab they clicked during the PUT included: the answer is data, not a redirect
  // React Router could drop). Replace, not push: the old address is dead.
  //
  // Only for a save sent to where the guard still is (fourth cold review #1): an autosave sent
  // to `old` that a Rename overtook answers for a page that has moved on, and following it would
  // walk the drafts and the editor back to a dead slug. The machine refuses it too.
  //
  // Where to: a navigation the author started after the answer (a tab, a link out) has not
  // changed the URL yet, so it is read from `useNavigation()`; theirs stands unless it is a tab
  // of this editor, which is mapped to the new slug (followAfterRename, fourth review #3).
  const navigate = useNavigate();
  const renamed = useCallback(
    (from: string, to: string, stamp: string) => {
      if (from !== stateRef.current.slug) return;
      moveEditorDraft(from, to);
      keepDraftBase(to, stamp);
      dispatch({ type: "renamed", from, slug: to, base: stamp });
      const follow = followAfterRename(window.location, pendingRef.current, from, to);
      if (follow) void navigate(follow, { replace: true });
    },
    [dispatch, navigate],
  );

  return { changed, keptOffer, base, at, renamed, schedule, settled, lost, flush, restoreKept, discardKept };
}
