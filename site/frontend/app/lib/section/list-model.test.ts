// BACKLOG-0340 (a) — the numbered list in the editor model. `ol` is ListNode's twin, so every
// list command must serve it without asking which list it is, and the save boundary must carry
// it through intact (a stale-draft coercer that only knew `ul` would flatten a numbered list
// into an empty paragraph — silent data loss).

import { describe, expect, it } from "vitest";

import {
  ALLOWED_NODE_TYPES,
  type SectionBlock,
  coerceSectionBlocks,
  getList,
  getNode,
  insertListItem,
  itemAddr,
  contentAddr,
  list,
  listItem,
  moveListItem,
  nodeText,
  pruneEmptyOptionals,
  removeListItem,
  run,
  sectionIsComplete,
  setListKind,
  setNode,
} from "./section-model";

const numbered = (...texts: string[]): SectionBlock => ({
  type: "section",
  keep_narrow: false,
  content: [list(texts.map((t) => listItem(t ? [run(t)] : [])), "ol")],
});

describe("(a) ol — a numbered list is a list to every command", () => {
  it("is in the closed vocabulary", () => {
    expect(ALLOWED_NODE_TYPES).toContain("ol");
  });

  it("list(items, 'ol') builds an <ol> born with one item by default", () => {
    expect(list(undefined, "ol")).toEqual({ type: "ol", items: [{ type: "li", inlines: [] }] });
  });

  it("getList finds it; its items are prose at an item address", () => {
    const b = numbered("one", "two");
    expect(getList(b, 0)?.type).toBe("ol");
    expect(getNode(b, contentAddr(0))).toBeUndefined(); // the list itself is not prose
    const next = setNode(b, itemAddr(0, 1), listItem([run("TWO")]));
    expect((getList(next, 0)?.items ?? []).map((i) => nodeText(i))).toEqual(["one", "TWO"]);
    expect(getList(next, 0)?.type).toBe("ol"); // an inline edit never changes the list's kind
  });

  it("insert / move / remove items keep it numbered", () => {
    let b = numbered("a", "b");
    b = insertListItem(b, 0, 2, [run("c")]).block;
    b = moveListItem(b, 0, 2, "up");
    expect(getList(b, 0)?.type).toBe("ol");
    expect((getList(b, 0)?.items ?? []).map((i) => nodeText(i))).toEqual(["a", "c", "b"]);
    b = removeListItem(b, 0, 0);
    expect((getList(b, 0)?.items ?? []).map((i) => nodeText(i))).toEqual(["c", "b"]);
  });

  it("removing the last item removes the list, as with ul", () => {
    expect(removeListItem(numbered("only"), 0, 0).content).toEqual([]);
  });
});

describe("(a) ol — the rail's Numbered switch flips the kind and keeps the items", () => {
  it("ul → ol → ul round-trips the items", () => {
    const bulleted: SectionBlock = { ...numbered("x", "y"), content: [list([listItem([run("x")]), listItem([run("y")])])] };
    const asOl = setListKind(bulleted, 0, "ol");
    expect(getList(asOl, 0)).toEqual({ type: "ol", items: getList(bulleted, 0)!.items });
    expect(setListKind(asOl, 0, "ul")).toEqual(bulleted);
  });

  it("is identity when already that kind, and a no-op off a list", () => {
    const b = numbered("x");
    expect(setListKind(b, 0, "ol")).toBe(b);
    expect(setListKind(b, 5, "ul")).toBe(b);
  });
});

describe("(a) ol — the save boundary carries it intact", () => {
  it("coercion keeps an ol an ol (never flattened to a paragraph)", () => {
    const [coerced] = coerceSectionBlocks([
      {
        type: "section",
        keep_narrow: false,
        content: [{ type: "ol", items: [{ inlines: [{ text: "a" }] }, "junk"] }],
      },
    ] as unknown as { type: string }[]) as unknown as SectionBlock[];
    expect(coerced.content![0]).toEqual(list([listItem([run("a")])], "ol"));
  });

  it("prunes empty steps, and an all-empty numbered list goes with them", () => {
    expect(getList(pruneEmptyOptionals(numbered("a", "")), 0)?.items).toHaveLength(1);
    expect(pruneEmptyOptionals(numbered("", "")).content).toEqual([]);
  });

  it("the publish mirror counts a numbered step as body", () => {
    expect(sectionIsComplete(numbered("a"))).toBe(true);
    expect(sectionIsComplete(numbered(" "))).toBe(false);
  });
});
