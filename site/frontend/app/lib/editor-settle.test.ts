// What the editor's fetcher going idle means for the save it carried, and the settle step that
// re-baselines the form (second and third cold reviews). A first publish that renames the post
// now ANSWERS with the new slug instead of redirecting, so it is settled like every other save
// and the editor follows to the new address itself (addressAfterRename).

import { describe, expect, it } from "vitest";
import { addressAfterRename, followAfterRename, landSave, settleKind } from "./editor-settle";

const base = { idle: true, sentSeq: 3, handledSeq: 2 };

describe("settleKind", () => {
  it("waits while the fetcher is busy, or when this send was already handled", () => {
    expect(settleKind({ ...base, idle: false, answerSeq: 3 })).toBe("wait");
    expect(settleKind({ ...base, handledSeq: 3, answerSeq: 3 })).toBe("wait");
  });
  it("an answer carrying this send's number is its answer", () => {
    expect(settleKind({ ...base, answerSeq: 3 })).toBe("answer");
  });
  it("no answer (or an older one) is lost, wherever the editor now is: there is no redirect to infer", () => {
    // Third review #4: a dropped 401 login redirect during a Rename used to read as "redirected".
    expect(settleKind({ ...base, answerSeq: undefined })).toBe("lost");
    expect(settleKind({ ...base, answerSeq: 2 })).toBe("lost");
  });
});

describe("addressAfterRename — the editor follows its own save to the new address", () => {
  it("keeps the tab the author is on, and the query", () => {
    expect(addressAfterRename("/workbench/untitled-post-ab12/content", "?x=1", "untitled-post-ab12", "menopause")).toBe(
      "/workbench/menopause/content?x=1",
    );
    expect(addressAfterRename("/workbench/untitled-post-ab12", "", "untitled-post-ab12", "menopause")).toBe(
      "/workbench/menopause",
    );
  });
  it("a path that is not this editor's (the author already left) is not followed", () => {
    expect(addressAfterRename("/workbench/pages", "", "untitled-post-ab12", "menopause")).toBeNull();
    expect(addressAfterRename("/workbench/untitled-post-ab12x", "", "untitled-post-ab12", "menopause")).toBeNull();
  });
});

describe("followAfterRename — fourth review #3: the author's pending navigation wins", () => {
  const here = { pathname: "/workbench/untitled-post-ab12", search: "" };
  it("no navigation pending: the editor's own address, mapped to the new slug", () => {
    expect(followAfterRename(here, null, "untitled-post-ab12", "menopause")).toBe("/workbench/menopause");
  });
  it("a pending tab change inside this editor is mapped (the tab the author chose)", () => {
    const pending = { pathname: "/workbench/untitled-post-ab12/media", search: "?a=1" };
    expect(followAfterRename(here, pending, "untitled-post-ab12", "menopause")).toBe("/workbench/menopause/media?a=1");
  });
  it("a pending navigation out of this editor is left alone", () => {
    expect(followAfterRename(here, { pathname: "/workbench/pages", search: "" }, "untitled-post-ab12", "menopause")).toBeNull();
    expect(followAfterRename(here, { pathname: "/", search: "" }, "untitled-post-ab12", "menopause")).toBeNull();
  });
  it("a pending navigation already at the new address needs nothing", () => {
    const pending = { pathname: "/workbench/menopause/content", search: "" };
    expect(followAfterRename(here, pending, "untitled-post-ab12", "menopause")).toBeNull();
  });
  it("slugs are compared and written URL-encoded, as the action address is (fourth review #6)", () => {
    expect(addressAfterRename("/workbench/caf%C3%A9", "", "café", "menu")).toBe("/workbench/menu");
    expect(addressAfterRename("/workbench/a", "", "a", "b c")).toBe("/workbench/b%20c");
  });
});

type F = { title: string; blocks: string[] };
function fakeForm(values: F) {
  const calls: string[] = [];
  const form = {
    values,
    setValues: (p: Partial<F>) => {
      form.values = { ...form.values, ...p };
    },
    markSaved: (sent: F) => void calls.push(`markSaved:${sent.title}`),
    clearPersisted: () => void calls.push("clearPersisted"),
  };
  return { form, calls };
}

describe("landSave — a publish that renames is settled like any other save", () => {
  it("after the publish lands, the next save's Undo target is the PUBLISHED body", () => {
    const snapshot = { current: { title: "Untitled post", blocks: [] } as F };
    // The publish carried edits (a title, a block): landed with what was sent.
    const published: F = { title: "Menopause", blocks: ["gallery"] };
    const { form, calls } = fakeForm(published);
    expect(landSave(form, published, snapshot)).toEqual({ title: "Untitled post", blocks: [] });
    expect(snapshot.current).toEqual(published); // the 0340 hold now knows the block was saved
    expect(calls).toEqual(["markSaved:Menopause", "clearPersisted"]);
    // The next save lands: its Undo goes back to the published title, not the placeholder.
    const edited: F = { title: "Menopause moments", blocks: ["gallery"] };
    form.values = edited;
    expect(landSave(form, edited, snapshot)).toEqual(published);
  });

  it("an edit typed while the save was out stays dirty (the persisted draft is kept)", () => {
    const snapshot = { current: { title: "A", blocks: [] } as F };
    const { form, calls } = fakeForm({ title: "AB", blocks: [] });
    landSave(form, { title: "A!", blocks: [] }, snapshot);
    expect(calls).toEqual(["markSaved:A!"]);
  });
});
