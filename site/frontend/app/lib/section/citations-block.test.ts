import { describe, it, expect } from "vitest";

import {
  emptyCitation,
  emptyCitationsBlock,
  addCitation,
  removeCitation,
  moveCitation,
  updateCitation,
} from "./citations-block";

describe("citations-block model (BLOCKS-09)", () => {
  it("emptyCitation mints a stable, slug-shaped, unique cid", () => {
    const a = emptyCitation();
    const b = emptyCitation();
    expect(a.cid).not.toBe(b.cid);
    // matches the backend SLUG_REGEX shape (^[a-z0-9][a-z0-9-]*$)
    expect(a.cid).toMatch(/^[a-z0-9][a-z0-9-]*$/);
    expect(a.title).toBe("");
  });

  it("add / remove / move / update preserve cids and order", () => {
    let block = emptyCitationsBlock();
    block = addCitation(addCitation(block));
    const [c0, c1] = block.citations!;
    block = updateCitation(block, 0, { ...c0, title: "First" });
    block = updateCitation(block, 1, { ...c1, title: "Second" });
    expect(block.citations!.map((c) => c.title)).toEqual(["First", "Second"]);

    block = moveCitation(block, 0, "down");
    expect(block.citations!.map((c) => c.title)).toEqual(["Second", "First"]);
    // cid stays glued to its citation across the move (a reference never breaks).
    expect(block.citations!.map((c) => c.cid)).toEqual([c1.cid, c0.cid]);

    block = removeCitation(block, 0);
    expect(block.citations!.map((c) => c.title)).toEqual(["First"]);
  });
});
