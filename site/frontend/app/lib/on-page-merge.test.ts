import { describe, expect, it } from "vitest";

import { onPageThisSession } from "./on-page-merge";

const m = (id: string) => ({ id, filename: `${id}.png` });

describe("onPageThisSession (BACKLOG-0316)", () => {
  it("an upload made with this page's id is on this page at once, newest first", () => {
    const merged = onPageThisSession([m("a")], [m("new2"), m("new1")], new Set());
    expect(merged.map((x) => x.id)).toEqual(["new2", "new1", "a"]);
  });

  it("an upload the loader already lists appears once (after leaving and returning)", () => {
    const merged = onPageThisSession([m("new1"), m("a")], [m("new1")], new Set());
    expect(merged.map((x) => x.id)).toEqual(["new1", "a"]);
  });

  it("a delete this session leaves the merged list, upload or loader row alike", () => {
    const merged = onPageThisSession([m("a"), m("b")], [m("new1")], new Set(["new1", "b"]));
    expect(merged.map((x) => x.id)).toEqual(["a"]);
  });

  it("with nothing uploaded or deleted it is the loader's list", () => {
    const loader = [m("a"), m("b")];
    expect(onPageThisSession(loader, [], new Set())).toEqual(loader);
  });
});
