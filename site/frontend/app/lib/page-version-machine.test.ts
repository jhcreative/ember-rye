// The editor's version guard as a pure machine (BACKLOG-0456; v1.1.3 cold review #1 and #5).
// Every event the hook sees, replayed here: the paths that froze or falsely latched the editor
// are sequences of events, so they are tested as sequences.

import { describe, expect, it } from "vitest";
import { initialGuard, keepAtLeave, pendingAtLeave, step, type GuardAction, type GuardState } from "./page-version-machine";

type V = { title: string };
type S = "draft" | "published";

const T0 = "2026-10-22T21:27:31.204518Z";
const T1 = "2026-10-22T21:33:13.881002Z";
const T2 = "2026-10-22T21:40:02.000117Z";

/** Run events in order; collect every action. */
function run(state: GuardState<V, S>, ...events: Parameters<typeof step<V, S>>[1][]) {
  const actions: GuardAction<V, S>[] = [];
  for (const e of events) {
    const r = step(state, e);
    state = r.state;
    actions.push(...r.actions);
  }
  return { state, actions };
}

/** The sends, without their sequence numbers (asserted on their own where they matter). */
const sends = (actions: GuardAction<V, S>[]) =>
  (actions.filter((a) => a.type === "send") as Extract<GuardAction<V, S>, { type: "send" }>[]).map(
    ({ seq: _seq, ...rest }) => rest,
  );

function mounted(slug = "post", loaded = T0) {
  return run(initialGuard<V, S>(slug, loaded), { type: "loaded", slug, loaded, now: 0 }).state;
}

describe("one write at a time", () => {
  it("sends on the current base, queues behind a write in flight, and flushes on the answer's base", () => {
    let { state, actions } = run(mounted(), { type: "schedule", values: { title: "a" }, now: 10 });
    expect(sends(actions)).toEqual([{ type: "send", values: { title: "a" }, status: undefined, base: T0 }]);
    ({ state, actions } = run(state, { type: "schedule", values: { title: "ab" }, now: 20 }));
    expect(sends(actions)).toEqual([]); // queued, not a second submit mid-flight
    ({ state, actions } = run(
      state,
      { type: "settled", answer: { error: null, updated_at: T1 }, seq: 1, now: 30 },
      { type: "flush", now: 30 },
    ));
    expect(sends(actions)).toEqual([{ type: "send", values: { title: "ab" }, status: undefined, base: T1 }]);
  });

  it("a Publish queued behind an autosave keeps its status flip", () => {
    const { actions } = run(
      mounted(),
      { type: "schedule", values: { title: "a" }, now: 10 },
      { type: "schedule", values: { title: "a" }, status: "published", now: 11 },
      { type: "schedule", values: { title: "ab" }, now: 12 },
      { type: "settled", answer: { error: null, updated_at: T1 }, seq: 1, now: 20 },
      { type: "flush", now: 20 },
    );
    expect(sends(actions).at(-1)).toMatchObject({ values: { title: "ab" }, status: "published" });
  });
});

describe("third review #1 — a first publish renames the post, and the save ANSWERS (no redirect)", () => {
  // The action now answers data with the new slug (a redirect could be dropped by any GET
  // navigation the author started during the PUT). The editor lands the save, tells the guard
  // the address moved (`renamed`, with the answered version), and navigates there itself.
  it("the answer and the rename move the guard to the new address and its version", () => {
    const { state, actions } = run(
      mounted("untitled-post-ab12"),
      { type: "schedule", values: { title: "Menopause" }, status: "published", now: 10 },
      { type: "settled", answer: { error: null, updated_at: T1, slug: "menopause" }, seq: 1, now: 20 },
      { type: "renamed", from: "untitled-post-ab12", slug: "menopause", base: T1 },
      { type: "flush", now: 20 },
      { type: "schedule", values: { title: "Menopause moments" }, now: 30 },
    );
    expect(state.slug).toBe("menopause");
    expect(sends(actions).at(-1)).toEqual({ type: "send", values: { title: "Menopause moments" }, status: undefined, base: T1 });
  });

  it("the new address's loader bringing our own version is quiet (no mountBase, no latch)", () => {
    const { state } = run(
      mounted("untitled-post-ab12"),
      { type: "schedule", values: { title: "M" }, status: "published", now: 10 },
      { type: "settled", answer: { error: null, updated_at: T1, slug: "m" }, seq: 1, now: 20 },
      { type: "renamed", from: "untitled-post-ab12", slug: "m", base: T1 },
      { type: "loaded", slug: "m", loaded: T1, base: T0, now: 25 }, // a stale kept base is ignored
    );
    expect(state.base).toBe(T1);
    expect(state.changed).toBe(false);
  });

  it("someone else's write between our rename and the new loader still latches", () => {
    const { state } = run(
      mounted("untitled-post-ab12"),
      { type: "renamed", from: "untitled-post-ab12", slug: "m", base: T1 },
      { type: "loaded", slug: "m", loaded: T2, now: 25 },
    );
    expect(state.changed).toBe(true);
  });

  it("an edit queued behind the publish goes out on the new base", () => {
    const { actions } = run(
      mounted("untitled-post-ab12"),
      { type: "schedule", values: { title: "M" }, status: "published", now: 10 },
      { type: "schedule", values: { title: "Me" }, now: 11 },
      { type: "settled", answer: { error: null, updated_at: T1, slug: "m" }, seq: 1, now: 20 },
      { type: "renamed", from: "untitled-post-ab12", slug: "m", base: T1 },
      { type: "flush", now: 20 },
    );
    expect(sends(actions).at(-1)).toMatchObject({ values: { title: "Me" }, base: T1 });
  });
});

describe("fourth review #1 — a late autosave answer after a Rename is not a rename back", () => {
  // An autosave is out at `old`; a Rename (its own fetcher) lands first and the loader moves the
  // guard to `new`; React Router then settles the autosave in the same commit. Its answer names
  // `old`, which differs from the guard's `new`: the editor used to call renamed("old").
  it("a renamed event from an address the guard has left is ignored", () => {
    const { state } = run(
      mounted("old"),
      { type: "schedule", values: { title: "a" }, now: 10 }, // seq 1, sent to old
      { type: "loaded", slug: "new", loaded: T2, now: 15 }, // the Rename landed first
      { type: "settled", answer: { error: null, updated_at: T1 }, seq: 1, now: 16 },
      { type: "renamed", from: "old", slug: "old", base: T1 },
    );
    expect(state.slug).toBe("new");
    expect(state.base).toBe(T2); // never backward
  });

  it("a rename never moves the base backward", () => {
    const { state } = run(mounted("old", T2), { type: "renamed", from: "old", slug: "new", base: T1 });
    expect(state.slug).toBe("new");
    expect(state.base).toBe(T2);
  });
});

describe("second review #2 — a Rename is a new address, not the answer to our autosave", () => {
  it("a late autosave answer older than the rename's version does not move the base back", () => {
    const { state, actions } = run(
      mounted("post"),
      { type: "schedule", values: { title: "a" }, now: 10 }, // seq 1, in flight
      { type: "loaded", slug: "renamed", loaded: T2, now: 15 }, // Rename's own fetcher redirected
      { type: "settled", answer: { error: null, updated_at: T1 }, seq: 1, now: 20 }, // late, older
      { type: "flush", now: 20 },
      { type: "schedule", values: { title: "ab" }, now: 30 },
    );
    expect(state.base).toBe(T2);
    expect(sends(actions).at(-1)).toMatchObject({ values: { title: "ab" }, base: T2 });
  });

  it("the new address alone does not clear a write in flight", () => {
    const { state } = run(
      mounted("post"),
      { type: "schedule", values: { title: "a" }, now: 10 },
      { type: "loaded", slug: "renamed", loaded: T2, now: 15 },
    );
    expect(state.inFlight).toBe(1);
  });

  it("an answer for an older send never clears the newer send's flag", () => {
    const { state } = run(
      mounted("post"),
      { type: "schedule", values: { title: "a" }, now: 10 }, // seq 1
      { type: "lost", seq: 1, now: 11 },
      { type: "checked", current: T0, now: 12 },
      { type: "schedule", values: { title: "ab" }, now: 13 }, // seq 2
      { type: "settled", answer: { error: null, updated_at: T1 }, seq: 1, now: 14 }, // seq 1, late
    );
    expect(state.inFlight).toBe(2);
    expect(state.base).toBe(T1); // our own write's stamp, newer: still the truth
  });
});

describe("second review #3 — no answer at all (kept for the dropped 401 login redirect)", () => {
  it("settles as unknown: clears the flag, asks the server, and the waiting save goes", () => {
    const { state, actions } = run(
      mounted("post"),
      { type: "schedule", values: { title: "a" }, status: "published", now: 10 }, // seq 1
      { type: "schedule", values: { title: "ab" }, now: 11 }, // queued
      { type: "lost", seq: 1, now: 20 }, // a tab navigation dropped the redirect
      { type: "checked", current: T0, now: 21 },
    );
    expect(actions).toContainEqual({ type: "check" });
    expect(sends(actions).at(-1)).toMatchObject({ values: { title: "ab" }, base: T0 });
    expect(state.inFlight).toBe(2);
  });

  it("a moved page found by that check latches", () => {
    const { state } = run(
      mounted("post"),
      { type: "schedule", values: { title: "a" }, now: 10 },
      { type: "lost", seq: 1, now: 20 },
      { type: "checked", current: T1, now: 21 },
    );
    expect(state.changed).toBe(true);
  });

  it("a lost signal for an older send, in the same tick as a newer send, is ignored", () => {
    let s = run(mounted("post"), { type: "schedule", values: { title: "a" }, now: 10 }).state;
    s = { ...s, inFlight: 2, seq: 2 }; // seq 2 went out in the same tick
    const r = run(s, { type: "lost", seq: 1, now: 11 });
    expect(r.state.inFlight).toBe(2);
    expect(r.actions).toEqual([]);
  });
});

describe("cold review #5 — the loader re-run while our own save is in flight", () => {
  it("bringing back our own new stamp does not latch a solo editor", () => {
    const { state, actions } = run(
      mounted(),
      { type: "schedule", values: { title: "a" }, now: 10 },
      { type: "loaded", slug: "post", loaded: T1, now: 15 }, // a media attach revalidated
      { type: "settled", answer: { error: null, updated_at: T1 }, seq: 1, now: 20 },
    );
    expect(state.changed).toBe(false);
    expect(actions.some((a) => a.type === "latch")).toBe(false);
  });

  it("an OLDER stamp from a revalidation that raced our save is not a move either", () => {
    const { state } = run(
      mounted(),
      { type: "schedule", values: { title: "a" }, now: 10 },
      { type: "settled", answer: { error: null, updated_at: T1 }, seq: 1, now: 20 },
      { type: "loaded", slug: "post", loaded: T0, now: 25 },
    );
    expect(state.changed).toBe(false);
  });

  it("a NEWER stamp on the same page while idle is someone else's write: latch", () => {
    const { state, actions } = run(mounted(), { type: "loaded", slug: "post", loaded: T2, now: 25 });
    expect(state.changed).toBe(true);
    expect(actions).toContainEqual({ type: "latch" });
  });
});

describe("the latch (AC-2)", () => {
  it("a 409 latches; later saves are kept, never sent", () => {
    const { state, actions } = run(
      mounted(),
      { type: "schedule", values: { title: "a" }, now: 10 },
      { type: "settled", answer: { error: "x", code: "PAGE_CHANGED" }, seq: 1, now: 20 },
      { type: "schedule", values: { title: "ab" }, now: 30 },
    );
    expect(state.changed).toBe(true);
    expect(state.inFlight).toBeNull();
    expect(sends(actions)).toHaveLength(1);
    expect(actions).toContainEqual({ type: "keep", values: { title: "ab" } });
  });
});

describe("the early check (AC-3)", () => {
  it("the first save after a minute idle checks first; a moved page latches and sends nothing", () => {
    const { state, actions } = run(
      mounted(),
      { type: "schedule", values: { title: "a" }, now: 60_000 },
      { type: "checked", current: T1, now: 60_100 },
    );
    expect(actions[0]).toEqual({ type: "check" });
    expect(sends(actions)).toEqual([]);
    expect(state.changed).toBe(true);
  });

  it("an unmoved page sends the waiting save; an unreadable one does too (the server still guards)", () => {
    for (const current of [T0, null]) {
      const { actions } = run(
        mounted(),
        { type: "schedule", values: { title: "a" }, now: 60_000 },
        { type: "checked", current, now: 60_100 },
      );
      expect(sends(actions)).toEqual([{ type: "send", values: { title: "a" }, status: undefined, base: T0 }]);
    }
  });

  it("focus asks once, and not while a write or a check is in flight", () => {
    const idle = run(mounted(), { type: "focus" }, { type: "focus" });
    expect(idle.actions).toEqual([{ type: "check" }]);
    const busy = run(mounted(), { type: "schedule", values: { title: "a" }, now: 10 }, { type: "focus" });
    expect(busy.actions.filter((a) => a.type === "check")).toEqual([]);
  });

  it("a check that raced our own save is dropped", () => {
    const { state } = run(
      mounted(),
      { type: "focus" },
      { type: "checked", current: T1, now: 5 }, // ok: T1 here is someone else's — latches
    );
    expect(state.changed).toBe(true);
    // Versus: our own save moved the base while the check was out.
    let s = mounted();
    s = run(s, { type: "focus" }).state;
    s = { ...s, base: T1 }; // our write landed meanwhile
    expect(run(s, { type: "checked", current: T0, now: 6 }).state.changed).toBe(false);
  });
});

describe("mount", () => {
  it("a restored 401 draft's own base wins over the loaded one", () => {
    const s = run(initialGuard<V, S>("post", T1), { type: "loaded", slug: "post", loaded: T1, base: T0, now: 0 }).state;
    expect(s.base).toBe(T0);
  });
});

describe("BACKLOG-0460 — leaving the editor with a save out", () => {
  it("a write in flight or a save queued behind it is pending at leave; an idle guard is not", () => {
    expect(pendingAtLeave(mounted())).toBe(false);
    const out = run(mounted(), { type: "schedule", values: { title: "a" }, status: "published", now: 10 }).state;
    expect(pendingAtLeave(out)).toBe(true);
    const queued = run(out, { type: "schedule", values: { title: "ab" }, now: 11 }).state;
    expect(pendingAtLeave(queued)).toBe(true);
    const settled = run(queued, { type: "settled", answer: { error: null, updated_at: T1 }, seq: 1, now: 20 }).state;
    expect(pendingAtLeave(settled)).toBe(true); // the queued edit has not gone yet
    expect(pendingAtLeave(run(settled, { type: "flush", now: 20 }, { type: "settled", answer: { error: null, updated_at: T2 }, seq: 2, now: 30 }).state)).toBe(false);
  });
});

describe("cold review of 0460 — when the leave keeper keeps, and when it must not", () => {
  const out = () => run(mounted(), { type: "schedule", values: { title: "a" }, status: "published", now: 10 }).state;
  const plain = { dirty: true, offering: false, current: "/workbench/pages", pending: null, expired: false };
  it("keeps a dirty edit when a save is out and the author leaves for another page", () => {
    expect(keepAtLeave(out(), plain)).toBe(true);
  });
  it("#4: never on the way to /login: the 401 floor auto-restores that draft (AC-FORMS01.14)", () => {
    expect(keepAtLeave(out(), { ...plain, current: "/login" })).toBe(false);
    expect(keepAtLeave(out(), { ...plain, current: "/workbench/post", pending: "/login" })).toBe(false);
    expect(keepAtLeave(out(), { ...plain, expired: true })).toBe(false);
    expect(keepAtLeave(out(), { ...plain, current: "/loginx" })).toBe(true); // a path, not a prefix
  });
  it("#6: never over a kept change still on offer", () => {
    expect(keepAtLeave(out(), { ...plain, offering: true })).toBe(false);
  });
  it("nothing to keep when nothing is pending or nothing is unsaved", () => {
    expect(keepAtLeave(mounted(), plain)).toBe(false);
    expect(keepAtLeave(out(), { ...plain, dirty: false })).toBe(false);
  });
});
