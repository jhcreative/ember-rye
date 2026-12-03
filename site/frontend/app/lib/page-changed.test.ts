// BACKLOG-0456 — the editor's half of "a stale tab must not save over newer content".
// Node-only vitest (no component tooling): `window.sessionStorage` is stubbed with the
// smallest object the keeper reads, as in session-expired.test.ts.

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  IDLE_RECHECK_MS,
  PAGE_CHANGED_LINE,
  checkStillApplies,
  dropChangedDraft,
  fetchPageVersion,
  keepChangedDraft,
  keepDraftBase,
  keptChangedDraft,
  keptDraftBase,
  mountBase,
  needsIdleCheck,
  pageApiPath,
  pageChangedOf,
  pageMoved,
  sameDraft,
  loadedIsNewer,
  moveEditorDraft,
} from "./page-changed";
import { cleanFeedsOf } from "./feed-row";

const T0 = "2026-10-22T21:27:31.204518Z";
const T1 = "2026-10-22T21:33:13.881002Z";

function stubStorage(): Map<string, string> {
  const store = new Map<string, string>();
  vi.stubGlobal("window", {
    sessionStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    },
  });
  return store;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the line (AC-2)", () => {
  it("is the story's wording, verbatim", () => {
    expect(PAGE_CHANGED_LINE).toBe(
      "This page changed since you opened it. Reload to see the newer version. Your change is kept.",
    );
  });
});

describe("pageChangedOf — reading the 409", () => {
  it("returns the current version from a PAGE_CHANGED envelope", () => {
    const body = { error: { code: "PAGE_CHANGED", message: "x", details: { current_updated_at: T1 } } };
    expect(pageChangedOf(body)).toBe(T1);
  });
  it("is null for any other error, or a malformed body", () => {
    expect(pageChangedOf({ error: { code: "HOME_PAGE_PROTECTED", message: "x" } })).toBeNull();
    expect(pageChangedOf({ error: { code: "PAGE_CHANGED" } })).toBeNull();
    expect(pageChangedOf(null)).toBeNull();
    expect(pageChangedOf("PAGE_CHANGED")).toBeNull();
  });
  it("is null for the PUT's other 409, so the editor shows its message, not the stale line", () => {
    // v1.1.6 review M-1: a second top-level mount answers 409 MODULE_ALREADY_MOUNTED. The save
    // action falls through to backendErrorMessage, which shows `error.message` verbatim.
    const body = {
      error: { code: "MODULE_ALREADY_MOUNTED", message: 'This module is already on the page "Portfolio".' },
    };
    expect(pageChangedOf(body)).toBeNull();
  });
});

describe("pageMoved", () => {
  it("compares the server's strings exactly (no Date parse: microseconds matter)", () => {
    expect(pageMoved(T0, T0)).toBe(false);
    expect(pageMoved(T0, T1)).toBe(true);
    // Same millisecond, different microsecond: a different version.
    expect(pageMoved("2026-10-22T21:27:31.204518Z", "2026-10-22T21:27:31.204999Z")).toBe(true);
  });
  it("an unknown reading is not a move — a blip must never lock the editor", () => {
    expect(pageMoved(T0, null)).toBe(false);
  });
});

describe("needsIdleCheck (AC-3)", () => {
  it("checks before the first save after 60 s without contact", () => {
    expect(needsIdleCheck(0, IDLE_RECHECK_MS - 1)).toBe(false);
    expect(needsIdleCheck(0, IDLE_RECHECK_MS)).toBe(true);
    expect(IDLE_RECHECK_MS).toBe(60_000);
  });
});

describe("checkStillApplies — our own save is never someone else's", () => {
  it("drops an answer that raced our own save", () => {
    expect(checkStillApplies(T0, T0, false)).toBe(true);
    expect(checkStillApplies(T0, T1, false)).toBe(false); // our save moved the base meanwhile
    expect(checkStillApplies(T0, T0, true)).toBe(false); // our save is in flight
  });
});

describe("loadedIsNewer — ordering a loader's version against the base", () => {
  it("a later stamp is newer; an earlier one is a stale read", () => {
    expect(loadedIsNewer(T1, T0)).toBe(true);
    expect(loadedIsNewer(T0, T1)).toBe(false);
  });
  it("inside one millisecond, or unparseable, counts as newer: the safe side", () => {
    expect(loadedIsNewer("2026-10-22T21:27:31.204999Z", "2026-10-22T21:27:31.204518Z")).toBe(true);
    expect(loadedIsNewer("nonsense", T0)).toBe(true);
  });
});

describe("pageApiPath", () => {
  it("addresses a top-level page and a child", () => {
    expect(pageApiPath("about", null)).toBe("/api/pages/about");
    expect(pageApiPath("menopause-moments", "blog")).toBe("/api/pages/blog/menopause-moments");
  });
});

describe("fetchPageVersion (AC-3)", () => {
  it("returns the page's updated_at, asking for the draft view", async () => {
    const seen: string[] = [];
    const fake = async (input: string) => {
      seen.push(input);
      return new Response(JSON.stringify({ updated_at: T1 }), { status: 200 });
    };
    expect(await fetchPageVersion("menopause-moments", "blog", fake)).toBe(T1);
    expect(seen).toEqual(["/api/pages/blog/menopause-moments?preview=1"]);
  });
  it("is null on a non-2xx, a bad body, or a network failure", async () => {
    expect(await fetchPageVersion("a", null, async () => new Response("", { status: 500 }))).toBeNull();
    expect(await fetchPageVersion("a", null, async () => new Response("{}", { status: 200 }))).toBeNull();
    expect(
      await fetchPageVersion("a", null, async () => {
        throw new TypeError("network");
      }),
    ).toBeNull();
  });
});

describe("the kept change (AC-2)", () => {
  const ID = "3cdd055a-1400-4574-91ba-38fcae0b1d5e";
  it("is offered, not consumed: it survives a second reload until dropped", () => {
    stubStorage();
    keepChangedDraft(ID, { title: "Mine" });
    expect(keptChangedDraft(ID, "post")).toEqual({ title: "Mine" });
    expect(keptChangedDraft(ID, "post")).toEqual({ title: "Mine" });
    dropChangedDraft(ID, "post");
    expect(keptChangedDraft(ID, "post")).toBeNull();
  });
  it("is keyed by the page's id, so it survives the page changing address (BACKLOG-0460)", () => {
    const store = stubStorage();
    keepChangedDraft(ID, { title: "Mine" });
    expect([...store.keys()]).toEqual([`tlr:draft:page-changed:${ID}`]);
    expect(keptChangedDraft(ID, "untitled-post-ab12")).toEqual({ title: "Mine" });
    expect(keptChangedDraft(ID, "menopause")).toEqual({ title: "Mine" });
  });
  it("still reads (and drops) one kept under the slug, the key before 0460", () => {
    const store = stubStorage();
    store.set("tlr:draft:page-changed:post", JSON.stringify({ title: "Old key" }));
    expect(keptChangedDraft(ID, "post")).toEqual({ title: "Old key" });
    dropChangedDraft(ID, "post");
    expect(store.size).toBe(0);
  });
  it("lives apart from the form's persistKey slot, which is restored unasked", () => {
    const store = stubStorage();
    keepChangedDraft(ID, { title: "Mine" });
    expect(store.has("editor:post")).toBe(false);
  });
  it("degrades to nothing when storage is unavailable", () => {
    vi.stubGlobal("window", {
      sessionStorage: {
        getItem: () => {
          throw new Error("denied");
        },
        setItem: () => {
          throw new Error("denied");
        },
        removeItem: () => {
          throw new Error("denied");
        },
      },
    });
    expect(() => keepChangedDraft(ID, { a: 1 })).not.toThrow();
    expect(keptChangedDraft(ID, "post")).toBeNull();
    expect(() => dropChangedDraft(ID, "post")).not.toThrow();
  });
});

describe("sameDraft — a kept change that is already the page is not offered (BACKLOG-0460)", () => {
  it("compares values, not key order", () => {
    expect(sameDraft({ a: 1, b: [1, { c: 2, d: 3 }] }, { b: [1, { d: 3, c: 2 }], a: 1 })).toBe(true);
    expect(sameDraft({ title: "A" }, { title: "B" })).toBe(false);
    expect(sameDraft({ title: "A" }, { title: "A", extra: 1 })).toBe(false);
  });

  // BACKLOG-0462 AC-2: the save drops an incomplete feed row, so the page the server holds has
  // none. A kept copy that still has it is the same change, already saved: no offer.
  it("compares in the shape the save produces (the same clean landSave applies)", () => {
    const blankRow = { kind: "static", feed_type: "reviews", records: [{ quote: "", name: "" }] };
    const savedRow = { kind: "static", feed_type: "reviews", records: [] };
    const kept = { title: "A", feeds: [blankRow] };
    const loaded = { title: "A", feeds: [savedRow] };
    expect(sameDraft(kept, loaded)).toBe(false); // red before 0462: a false "wasn't saved"
    expect(sameDraft(kept, loaded, cleanFeedsOf as (v: typeof kept) => typeof kept)).toBe(true);
    // A real difference still counts after cleaning.
    expect(sameDraft({ ...kept, title: "B" }, loaded, cleanFeedsOf as (v: typeof kept) => typeof kept)).toBe(false);
  });
});

describe("mountBase — a restored 401 draft keeps the version it was written against", () => {
  it("uses the kept base only when the persisted draft is being restored", () => {
    expect(mountBase(T1, true, T0)).toBe(T0);
    expect(mountBase(T1, false, T0)).toBe(T1);
    expect(mountBase(T1, true, null)).toBe(T1);
  });
  it("round-trips the kept base through the keeper", () => {
    stubStorage();
    keepDraftBase("post", T0);
    expect(keptDraftBase("post")).toBe(T0);
  });
});

describe("moveEditorDraft — a rename in a live session takes the drafts along (third review #1, #3)", () => {
  it("the form's persisted draft follows to the new address; the old base is dropped", () => {
    const store = stubStorage();
    store.set("editor:untitled-post-ab12", '{"title":"Typed mid-save"}');
    store.set("tlr:draft:editor-base:untitled-post-ab12", JSON.stringify(T0));
    moveEditorDraft("untitled-post-ab12", "menopause");
    expect(store.get("editor:menopause")).toBe('{"title":"Typed mid-save"}');
    expect(store.has("editor:untitled-post-ab12")).toBe(false);
    expect(store.has("tlr:draft:editor-base:untitled-post-ab12")).toBe(false);
  });
  it("with nothing persisted here, a stale draft at the new address from an earlier visit is cleared", () => {
    const store = stubStorage();
    store.set("editor:menopause", '{"title":"from an earlier visit"}');
    moveEditorDraft("untitled-post-ab12", "menopause");
    expect(store.has("editor:menopause")).toBe(false); // never restored unasked into this page
  });
});
