import { describe, expect, it } from "vitest";

import {
  ALLOWED_NODE_TYPES,
  HEADLINE,
  INLINE_MARKS,
  type Inline,
  NODE_TYPES,
  type SectionBlock,
  applyPaste,
  applyTextEdit,
  coerceSectionBlocks,
  contentAddr,
  cta,
  dropIncompleteOuterBlocks,
  heldBackReason,
  deleteRange,
  emptySection,
  getList,
  firstIncompleteSectionIndex,
  getNode,
  headline,
  insertCiteRef,
  insertContent,
  insertListItem,
  insertText,
  itemAddr,
  list,
  listItem,
  moveContent,
  moveListItem,
  nodeText,
  paragraph,
  type ProseNode,
  pruneEmptyOptionals,
  rangeHasMark,
  rangeHref,
  rangeIsBold,
  removeContent,
  removeListItem,
  run,
  sectionIsComplete,
  setCta,
  setLink,
  setNode,
  splitNode,
  subheading,
  toggleBold,
  toggleMark,
} from "./section-model";

// ADR-0024 (the C-pivot) — the PURE editor model. The Section is no longer a flat
// `nodes[]` list with a line-type toggle; it is a BOUNDED, NAMED-FIELD composition:
// a REQUIRED born-occupied `headline` (h2), an ordered `content[]` list of
// interspersed h3/p nodes, and an OPTIONAL single `image` slot. These tests prove
// the closed vocabulary, the inline mark/link commands (preserved verbatim from
// ADR-0022), the typed-literal escaping, the structural content ops, the
// continuation-is-always-a-paragraph split, the paste-cannot-mint-a-2nd-heading
// invariant, and the publish-completeness mirror — all without a DOM (the surface
// wiring is proven by e2e, PP-14).

describe("AC-9 — the editor's vocabulary is exactly the allowed closed set", () => {
  it("node types the editor may produce are exactly {h2,h3,p} — no h1, no h4+", () => {
    expect([...NODE_TYPES].sort()).toEqual(["h2", "h3", "p"]);
  });
  // The set GREW on 2026-08-01 (Italic) and it is still CLOSED — which is the property
  // this test defends. Colour, underline, size and every other presentational style remain
  // unrepresentable: they are not in the list, and the list is the vocabulary.
  it("inline marks are exactly {strong,em} — no color/underline/size", () => {
    expect([...INLINE_MARKS]).toEqual(["strong", "em"]);
  });
  // `ol` joined 2026-10-04 (BACKLOG-0340) — still a closed set.
  it("allowed node types in a tree are exactly {h2,h3,p,figure,cta,ul,ol,li}", () => {
    expect([...ALLOWED_NODE_TYPES].sort()).toEqual([
      "cta",
      "figure",
      "h2",
      "h3",
      "li",
      "ol",
      "p",
      "ul",
    ]);
  });
});

describe("AC-2 — empty-state honesty", () => {
  it("a new Section is born with an occupied-but-empty headline and no content", () => {
    const s = emptySection();
    expect(s).toEqual({ type: "section", keep_narrow: false, headline: { type: "h2", inlines: [] }, content: [] });
  });
  it("getNode reads the headline slot and content positions; out-of-range is undefined", () => {
    const s: SectionBlock = {
      type: "section", keep_narrow: false,
      headline: headline([run("H")]),
      content: [paragraph([run("body")])],
    };
    expect(nodeText(getNode(s, HEADLINE)!)).toBe("H");
    expect(nodeText(getNode(s, contentAddr(0))!)).toBe("body");
    expect(getNode(s, contentAddr(9))).toBeUndefined();
  });
});

describe("AC-9 — bold is a mark; link is href; they co-occur (preserved from ADR-0022)", () => {
  it("toggleBold applies strong to a range, re-toggling removes it", () => {
    let n: ProseNode = paragraph([run("hello world")]);
    n = toggleBold(n, 0, 5); // "hello"
    expect(rangeIsBold(n, 0, 5)).toBe(true);
    expect(rangeIsBold(n, 6, 11)).toBe(false);
    n = toggleBold(n, 0, 5);
    expect(rangeIsBold(n, 0, 5)).toBe(false);
  });
  it("setLink adds an href to a range; clearing removes it, keeping text+marks", () => {
    let n: ProseNode = paragraph([run("click here")]);
    n = toggleBold(n, 0, 5); // bold "click"
    n = setLink(n, 0, 5, "/services");
    expect(rangeHref(n, 0, 5)).toBe("/services");
    expect(rangeIsBold(n, 0, 5)).toBe(true); // bold AND linked co-exist
    n = setLink(n, 0, 5, null);
    expect(rangeHref(n, 0, 5)).toBeNull();
    expect(rangeIsBold(n, 0, 5)).toBe(true); // bold survives the link removal
    expect(nodeText(n)).toBe("click here");
  });
  it("a run can be both bold and linked (link is not a mark)", () => {
    let n: ProseNode = paragraph([run("word")]);
    n = setLink(n, 0, 4, "https://x/y");
    n = toggleBold(n, 0, 4);
    const r = (n.inlines ?? [])[0] as Inline; // a paragraph run carries the rich shape
    expect(r.href).toBe("https://x/y");
    expect(r.marks).toEqual(["strong"]);
  });
});

describe("AC-3 — typed text is data, never markup", () => {
  it("inserting the literal '<b>hi</b>' stores literal text, no marks", () => {
    let n: ProseNode = paragraph([]);
    n = insertText(n, 0, "<b>hi</b>");
    expect(nodeText(n)).toBe("<b>hi</b>");
    expect((n.inlines ?? []).every((r) => ((r as Inline).marks ?? []).length === 0)).toBe(true);
  });
  it("inserted text inherits the left character's formatting", () => {
    let n: ProseNode = paragraph([{ type: "text", text: "AB", marks: ["strong"] }]);
    n = insertText(n, 1, "x"); // between A and B, inside the bold run
    expect(nodeText(n)).toBe("AxB");
    expect(((n.inlines ?? [])[0] as Inline).marks).toEqual(["strong"]);
  });
  it("deleteRange removes the selected characters", () => {
    const n = deleteRange(paragraph([run("abcdef")]), 1, 4);
    expect(nodeText(n)).toBe("aef");
  });
});

describe("AC-9 — setNode preserves a node's KIND (editing inlines can't change level)", () => {
  it("editing a content h3's inlines keeps it an h3 (never silently demoted to p)", () => {
    const s: SectionBlock = {
      type: "section", keep_narrow: false,
      headline: headline([run("H")]),
      content: [subheading([run("sub")])],
    };
    // Pass a paragraph as the node — setNode must keep the slot's existing h3 kind.
    const edited = setNode(s, contentAddr(0), paragraph([run("new")]));
    expect(edited.content![0].type).toBe("h3");
    expect(nodeText(edited.content![0])).toBe("new");
  });
  it("the headline slot is always an h2, whatever node is written into it", () => {
    const s = emptySection();
    const edited = setNode(s, HEADLINE, paragraph([run("Title")]));
    expect(edited.headline!.type).toBe("h2");
    expect(nodeText(edited.headline!)).toBe("Title");
  });
  it("an out-of-range content address is a no-op", () => {
    const s: SectionBlock = { type: "section", keep_narrow: false, headline: headline([]), content: [] };
    expect(setNode(s, contentAddr(3), paragraph([run("x")]))).toEqual(s);
  });
});

describe("ADR-0024 amend. — structural content ops (insert / remove / move)", () => {
  it("insertContent adds an empty h3 or p at a position and returns its index", () => {
    let s = emptySection();
    const a = insertContent(s, "h3", 0);
    expect(a.index).toBe(0);
    expect(a.block.content![0]).toEqual({ type: "h3", inlines: [] });
    s = a.block;
    const b = insertContent(s, "p", 1);
    expect(b.index).toBe(1);
    expect(b.block.content!.map((n) => n.type)).toEqual(["h3", "p"]);
  });
  it("removeContent drops the node at an index; out-of-range no-ops", () => {
    const s: SectionBlock = {
      type: "section", keep_narrow: false,
      headline: headline([]),
      content: [paragraph([run("a")]), paragraph([run("b")])],
    };
    expect(removeContent(s, 0).content!.map(nodeText)).toEqual(["b"]);
    expect(removeContent(s, 9)).toEqual(s); // no-op
  });
  it("moveContent reorders by one step (h3 and p alike); end-stops no-op", () => {
    const s: SectionBlock = {
      type: "section", keep_narrow: false,
      headline: headline([]),
      content: [paragraph([run("a")]), subheading([run("b")]), paragraph([run("c")])],
    };
    expect(moveContent(s, 1, "up").content!.map(nodeText)).toEqual(["b", "a", "c"]);
    expect(moveContent(s, 1, "down").content!.map(nodeText)).toEqual(["a", "c", "b"]);
    expect(moveContent(s, 0, "up")).toEqual(s); // first can't go up
    expect(moveContent(s, 2, "down")).toEqual(s); // last can't go down
  });
  it("pruneEmptyOptionals drops empty content nodes but never the headline", () => {
    const s: SectionBlock = {
      type: "section", keep_narrow: false,
      headline: headline([]), // empty headline survives (it returns to the prompt state)
      content: [paragraph([run("keep")]), paragraph([run("   ")]), subheading([])],
    };
    const pruned = pruneEmptyOptionals(s);
    expect(pruned.content!.map(nodeText)).toEqual(["keep"]);
    expect(pruned.headline).toEqual({ type: "h2", inlines: [] });
  });
});

describe("ADR-0024 — Enter splits, and the continuation is ALWAYS a paragraph", () => {
  it("splitting the headline caps it and pushes the remainder into a new first paragraph", () => {
    const s: SectionBlock = { type: "section", keep_narrow: false, headline: headline([run("Heading")]), content: [] };
    const { block, caret } = splitNode(s, HEADLINE, 4); // split "Head|ing"
    expect(nodeText(block.headline!)).toBe("Head");
    expect(block.content![0]).toMatchObject({ type: "p" });
    expect(nodeText(block.content![0])).toBe("ing");
    expect(caret).toEqual({ addr: contentAddr(0), offset: 0 });
  });
  it("splitting a content h3 keeps the left as h3 and makes the right a paragraph", () => {
    const s: SectionBlock = {
      type: "section", keep_narrow: false,
      headline: headline([]),
      content: [subheading([run("SubHead")])],
    };
    const { block, caret } = splitNode(s, contentAddr(0), 3); // "Sub|Head"
    expect(block.content![0]).toMatchObject({ type: "h3" });
    expect(nodeText(block.content![0])).toBe("Sub");
    expect(block.content![1]).toMatchObject({ type: "p" });
    expect(nodeText(block.content![1])).toBe("Head");
    expect(caret).toEqual({ addr: contentAddr(1), offset: 0 });
  });
});

describe("AC-1 — structured output round-trips (the tree is the value, no html field)", () => {
  it("a serialized content tree reloads to an identical tree (deep equal)", () => {
    const authored: SectionBlock = {
      type: "section", keep_narrow: false,
      headline: headline([run("Our work")]),
      content: [
        paragraph([
          { type: "text", text: "We build " },
          { type: "text", text: "fast", marks: ["strong"] },
          { type: "text", text: " sites — " },
          { type: "text", text: "see services", href: "/services" },
          { type: "text", text: "." },
        ]),
      ],
      image: null,
    };
    const reloaded = JSON.parse(JSON.stringify(authored)) as SectionBlock;
    expect(reloaded).toEqual(authored);
    // It is the typed composition, NOT a freeform-html string.
    expect(reloaded).not.toHaveProperty("html");
    expect(reloaded).not.toHaveProperty("nodes"); // the dead flat shape is gone
    expect(Array.isArray(reloaded.content)).toBe(true);
    expect(reloaded.headline!.type).toBe("h2");
  });
});

describe("ADR-0024 — old-shape coercion: a dead nodes[] draft migrates to content[]", () => {
  it("coerceSectionBlocks rewrites a flat nodes[] Section into the named-field model", () => {
    // The shape a pre-C draft/localStorage carries — the backend (extra='forbid')
    // would 422 it; coercion folds h2→headline, h3/p→content, first figure→image.
    const dead = {
      type: "section", keep_narrow: false,
      nodes: [
        { type: "h2", inlines: [{ text: "H" }] },
        { type: "h3", inlines: [{ text: "sub" }] },
        { type: "p", inlines: [{ text: "body" }] },
        { type: "figure", media_id: "m", alt: "a" },
      ],
    } as unknown as SectionBlock;
    const [coerced] = coerceSectionBlocks([dead]);
    expect(coerced).toEqual({
      type: "section", keep_narrow: false,
      headline: { type: "h2", inlines: [{ text: "H" }] },
      content: [
        { type: "h3", inlines: [{ text: "sub" }] },
        { type: "p", inlines: [{ type: "text", text: "body" }] },
      ],
      image: { type: "figure", media_id: "m", alt: "a", placement: "float-right", float_width: 400 },
    });
    expect(coerced).not.toHaveProperty("nodes");
  });

  it("coerceSectionBlocks preserves an author's 300 float width across a normalize pass — regression, it silently collapsed to 400 (only 600 was recognized as non-default)", () => {
    const section = {
      type: "section",
      keep_narrow: false,
      image: { type: "figure", media_id: "m", alt: "a", placement: "float-left", float_width: 300 },
    } as unknown as SectionBlock;
    const [coerced] = coerceSectionBlocks([section]);
    expect((coerced as SectionBlock).image?.float_width).toBe(300);
  });
});

describe("dropIncompleteOuterBlocks — save-boundary guard for empty image/media blocks", () => {
  const section = { type: "section", keep_narrow: false, headline: { type: "h2", inlines: [{ text: "H" }] }, content: [] };
  const code = { type: "code", html: "<p>x</p>" };

  it("drops a freshly-added EMPTY image block (no source) — the reported 422-on-add", () => {
    const blocks = [section, { type: "image", media_id: "", alt: "" }] as { type: string }[];
    expect(dropIncompleteOuterBlocks(blocks)).toEqual([section]);
  });

  it("drops a both-set image block (gallery_name AND media_id) — the xor is violated", () => {
    const blocks = [{ type: "image", media_id: "m-1", gallery_name: "g", alt: "a" }] as unknown as { type: string }[];
    expect(dropIncompleteOuterBlocks(blocks)).toEqual([]);
  });

  it("drops an inline image with a source but no alt yet (the second image gate)", () => {
    const blocks = [{ type: "image", media_id: "m-1", alt: "  " }] as unknown as { type: string }[];
    expect(dropIncompleteOuterBlocks(blocks)).toEqual([]);
  });

  it("KEEPS a complete inline image (media_id + alt) and a complete gallery ref", () => {
    const inline = { type: "image", media_id: "m-1", alt: "a panel" };
    const gallery = { type: "image", gallery_name: "about" };
    expect(dropIncompleteOuterBlocks([inline, gallery] as { type: string }[])).toEqual([inline, gallery]);
  });

  it("drops an empty media/feed block but keeps a bound one; passes sections + code through", () => {
    const emptyMedia = { type: "media" };
    const boundFeed = { type: "media", feed_name: "news" };
    const blocks = [section, emptyMedia, boundFeed, code] as { type: string }[];
    expect(dropIncompleteOuterBlocks(blocks)).toEqual([section, boundFeed, code]);
  });

  // The reported break: adding a Signup block and saving before typing a headline returned
  // "Save failed (HTTP 422). (blocks.0.signup.heading: String should have at least 1
  // character)". `heading` is min_length 1 at the edge and a fresh block is born empty, so
  // it must be held out of the PUT until the author has written one.
  it("drops a freshly-added signup with no heading yet — the reported 422-on-save", () => {
    const empty = { type: "signup", title: "", submit_label: "Sign up" };
    expect(dropIncompleteOuterBlocks([empty, section] as { type: string }[])).toEqual([section]);
  });

  it("drops a signup whose heading is only whitespace", () => {
    const blank = { type: "signup", title: "   ", submit_label: "Sign up" };
    expect(dropIncompleteOuterBlocks([blank] as { type: string }[])).toEqual([]);
  });

  it("KEEPS a signup once it has a title — description and redirect stay optional", () => {
    const ready = { type: "signup", title: "Join the list", submit_label: "Sign up" };
    expect(dropIncompleteOuterBlocks([ready] as { type: string }[])).toEqual([ready]);
  });
});

describe("heldBackReason — BACKLOG-0098: the notice and the save boundary are ONE rule", () => {
  type Block = { type: string } & Record<string, unknown>;
  const held: [string, Block, RegExp][] = [
    ["empty signup (a placeholder title is not a title)", { type: "signup", title: "", button_label: "Sign up" }, /add a title/],
    ["empty image", { type: "image", media_id: "", alt: "" }, /choose an image or a gallery/],
    ["image without alt", { type: "image", media_id: "m-1", alt: " " }, /alt text/],
    ["unbound media", { type: "media" }, /choose a feed/],
    ["video without an id", { type: "video", youtube_id: "nope" }, /YouTube link/],
    ["video without a description (0396)", { type: "video", youtube_id: "dQw4w9WgXcQ", upload_date: "2026-10-16" }, /add a description/],
    ["video whose upload date was cleared (0396)", { type: "video", youtube_id: "dQw4w9WgXcQ", description: "A film.", upload_date: "" }, /add an upload date/],
    ["empty blockquote", { type: "blockquote", quote: "  " }, /add the quote/],
  ];
  const saved: [string, Block][] = [
    ["titled signup", { type: "signup", title: "Get the letter" }],
    ["complete inline image", { type: "image", media_id: "m-1", alt: "a panel" }],
    ["bound media", { type: "media", feed_name: "news" }],
    ["valid video", { type: "video", youtube_id: "dQw4w9WgXcQ", description: "A film.", upload_date: "2026-10-16" }],
    ["video stored before 1.1.1, untouched (0396)", { type: "video", youtube_id: "dQw4w9WgXcQ", title: "Old" }],
    ["quote with text", { type: "blockquote", quote: "Less, but better." }],
    ["section", { type: "section" }],
    ["code", { type: "code", html: "<p>x</p>" }],
  ];

  it.each(held)("names why a %s is not saved yet, and the save drops it", (_n, block, reason) => {
    expect(heldBackReason(block)).toMatch(/^Not saved yet — /);
    expect(heldBackReason(block)).toMatch(reason);
    expect(dropIncompleteOuterBlocks([block])).toEqual([]);
  });

  it.each(saved)("says nothing about a %s, and the save keeps it", (_n, block) => {
    expect(heldBackReason(block)).toBeNull();
    expect(dropIncompleteOuterBlocks([block])).toEqual([block]);
  });
});

// AC-3 commit reduction — the beforeinput → next-block + caret path the rendered
// surface RUNS. applyTextEdit is that pure reduction, extracted so the commit→
// re-render contract is proven in vitest-node, not only the slow e2e (PP-14). Under C
// the address is a NodeAddr (headline slot or a content index), not a flat node index.
describe("AC-3 — applyTextEdit reduction (the commit path)", () => {
  it("EMPTY-HEADLINE first insert: empty section + 'h' into the headline → h2 run 'h'", () => {
    // A fresh Section's headline is born occupied-but-empty; typing 'h' must produce
    // an h2 carrying run 'h' and advance the caret to offset 1.
    const s = emptySection();
    const r = applyTextEdit(s, HEADLINE, 0, 0, "insert", "h");
    expect(r.changed).toBe(true);
    expect(r.block.headline).toEqual({ type: "h2", inlines: [{ type: "text", text: "h" }] });
    expect(r.caret).toEqual({ addr: HEADLINE, offset: 1 });
  });

  it("subsequent inserts append: 'h' then 'i' → 'hi' in the headline", () => {
    let s = emptySection();
    s = applyTextEdit(s, HEADLINE, 0, 0, "insert", "h").block;
    const r = applyTextEdit(s, HEADLINE, 1, 1, "insert", "i");
    expect(nodeText(r.block.headline!)).toBe("hi");
    expect(r.caret.offset).toBe(2);
  });

  it("insert replaces a selected range on a content node (start≠end)", () => {
    const s: SectionBlock = {
      type: "section", keep_narrow: false,
      headline: headline([]),
      content: [paragraph([run("abcdef")])],
    };
    const r = applyTextEdit(s, contentAddr(0), 1, 4, "insert", "X"); // replace "bcd"
    expect(nodeText(r.block.content![0])).toBe("aXef");
    expect(r.caret.offset).toBe(2);
  });

  it("deleteBackward removes the char before a collapsed caret; node-start no-ops", () => {
    const s: SectionBlock = {
      type: "section", keep_narrow: false,
      headline: headline([]),
      content: [paragraph([run("hi")])],
    };
    const r = applyTextEdit(s, contentAddr(0), 2, 2, "deleteBackward");
    expect(nodeText(r.block.content![0])).toBe("h");
    expect(r.caret.offset).toBe(1);
    // At offset 0 with a collapsed caret it is a node-merge (out of scope) → no-op.
    const noop = applyTextEdit(s, contentAddr(0), 0, 0, "deleteBackward");
    expect(noop.changed).toBe(false);
    expect(noop.block).toBe(s);
  });

  it("deleteForward removes the char after a collapsed caret; node-end no-ops", () => {
    const s: SectionBlock = {
      type: "section", keep_narrow: false,
      headline: headline([]),
      content: [paragraph([run("hi")])],
    };
    const r = applyTextEdit(s, contentAddr(0), 0, 0, "deleteForward");
    expect(nodeText(r.block.content![0])).toBe("i");
    expect(r.caret.offset).toBe(0);
    const noop = applyTextEdit(s, contentAddr(0), 2, 2, "deleteForward");
    expect(noop.changed).toBe(false);
  });

  it("targets the addressed node only — editing content[0] leaves the headline intact", () => {
    const s: SectionBlock = {
      type: "section", keep_narrow: false,
      headline: headline([run("H")]),
      content: [paragraph([])],
    };
    const r = applyTextEdit(s, contentAddr(0), 0, 0, "insert", "x");
    expect(nodeText(r.block.headline!)).toBe("H"); // headline untouched
    expect(nodeText(r.block.content![0])).toBe("x");
  });

  it("a missing address is a no-op (no throw, changed=false)", () => {
    const s = emptySection();
    const r = applyTextEdit(s, contentAddr(5), 0, 0, "insert", "x");
    expect(r.changed).toBe(false);
    expect(r.block).toBe(s);
  });

  it("typed literal '<b>hi</b>' stays escaped data through the reduction (AC-3)", () => {
    let s = emptySection();
    for (const ch of "<b>hi</b>") {
      const off = nodeText(s.headline!).length;
      s = applyTextEdit(s, HEADLINE, off, off, "insert", ch).block;
    }
    expect(nodeText(s.headline!)).toBe("<b>hi</b>");
    expect((s.headline!.inlines ?? []).every((r) => !((r as Inline).marks ?? []).length)).toBe(true);
  });
});

// AC-10 — applyPaste applies sanitized Paragraph[] at the caret. The load-bearing
// invariant: paste can NEVER mint a second heading — the first pasted paragraph's
// runs merge into the focused node (so pasting into the headline only lengthens the
// h2), and any further paragraphs land in `content[]` as `p` only.
describe("AC-10 — applyPaste cannot mint a second heading", () => {
  it("a single pasted paragraph into the headline just lengthens the h2 text", () => {
    const s: SectionBlock = { type: "section", keep_narrow: false, headline: headline([run("Hi")]), content: [] };
    const { block, caret } = applyPaste(s, HEADLINE, 2, 2, [paragraph([run("X")])]);
    expect(block.headline!.type).toBe("h2"); // still ONE h2 — no 2nd heading minted
    expect(nodeText(block.headline!)).toBe("HiX");
    expect(block.content).toEqual([]);
    expect(caret).toEqual({ addr: HEADLINE, offset: 3 });
  });

  it("a multi-paragraph paste spills the tail into content[] as paragraphs only", () => {
    const s: SectionBlock = {
      type: "section", keep_narrow: false,
      headline: headline([]),
      content: [paragraph([run("ab")])],
    };
    const pasted = [paragraph([run("1")]), paragraph([run("2")])];
    const { block, caret } = applyPaste(s, contentAddr(0), 1, 1, pasted); // caret in "a|b"
    expect(block.content!.map((n) => n.type)).toEqual(["p", "p"]); // never an h2/h3
    expect(block.content!.map(nodeText)).toEqual(["a1", "2b"]);
    expect(caret).toEqual({ addr: contentAddr(1), offset: 1 });
  });
});

// AC-8 — pasting rich content into a HEADING yields plain text only. The sanitizer
// produces Paragraph[] (which may carry strong/href); applyPaste strips those when the
// FOCUSED node is an h2/h3, so a heading run can never carry a mark/href (PlainInline).
describe("AC-8 — paste into a heading keeps text, drops strong + href", () => {
  it("a bold+linked pasted run merges into the headline as plain text", () => {
    const s: SectionBlock = { type: "section", keep_narrow: false, headline: headline([run("Title ")]), content: [] };
    const pasted = [paragraph([{ type: "text", text: "cited", marks: ["strong"], href: "https://x.example" }])];
    const { block } = applyPaste(s, HEADLINE, 6, 6, pasted);
    const runs = block.headline!.inlines ?? [];
    expect(nodeText(block.headline!)).toBe("Title cited");
    // No surviving formatting on ANY headline run (AC-8): no strong, no href.
    expect(runs.every((r) => !(r as Inline).marks?.length)).toBe(true);
    expect(runs.every((r) => !(r as Inline).href)).toBe(true);
  });

  it("a bold+linked pasted run merges into a subheading (h3) as plain text", () => {
    const s: SectionBlock = {
      type: "section", keep_narrow: false,
      headline: headline([]),
      content: [subheading([run("Sub")])],
    };
    const pasted = [paragraph([{ type: "text", text: "X", marks: ["strong"], href: "/y" }])];
    const { block } = applyPaste(s, contentAddr(0), 3, 3, pasted);
    const runs = (block.content![0] as ProseNode).inlines ?? [];
    expect(nodeText(block.content![0])).toBe("SubX");
    expect(runs.every((r) => !(r as Inline).marks?.length)).toBe(true);
    expect(runs.every((r) => !(r as Inline).href)).toBe(true);
  });

  it("a multi-paragraph paste into the headline: head stays plain, tail are rich p", () => {
    const s: SectionBlock = { type: "section", keep_narrow: false, headline: headline([run("H")]), content: [] };
    const pasted = [
      paragraph([{ type: "text", text: "one", marks: ["strong"] }]),
      paragraph([{ type: "text", text: "two", href: "https://x.example" }]),
    ];
    const { block } = applyPaste(s, HEADLINE, 1, 1, pasted);
    // The headline took the first pasted runs as PLAIN text (no strong).
    expect(nodeText(block.headline!)).toBe("Hone");
    expect((block.headline!.inlines ?? []).every((r) => !(r as Inline).marks?.length)).toBe(true);
    // The tail spilled into content[] as a paragraph KEEPING its href (paragraphs are rich).
    expect(block.content!.map((n) => n.type)).toEqual(["p"]);
    expect(((block.content![0] as ProseNode).inlines ?? [])[0]).toMatchObject({ text: "two", href: "https://x.example" });
  });
});

describe("AC-12 — incompleteness mirror matches the server publish-gate", () => {
  const complete: SectionBlock = {
    type: "section", keep_narrow: false,
    headline: headline([run("H")]),
    content: [paragraph([run("body")])],
  };
  it("a Section with a non-empty headline and a non-empty paragraph is complete", () => {
    expect(sectionIsComplete(complete)).toBe(true);
  });
  it("ADR-0092: the headline is optional — a headless Section with a body is complete (BACKLOG-0225)", () => {
    expect(
      sectionIsComplete({ type: "section", keep_narrow: false, headline: headline([]), content: [paragraph([run("body")])] }),
    ).toBe(true); // headless continuation prose
    expect(
      sectionIsComplete({ type: "section", keep_narrow: false, headline: headline([]), content: [subheading([run("sub")])] }),
    ).toBe(true); // hotfix.2: a subheading with text is content
    expect(
      sectionIsComplete({ type: "section", keep_narrow: false, headline: headline([run("H")]), content: [subheading([run("sub")])] }),
    ).toBe(true);
  });
  it("a Section that says nothing is still incomplete", () => {
    expect(
      sectionIsComplete({ type: "section", keep_narrow: false, headline: headline([run("H")]), content: [paragraph([run("   ")])] }),
    ).toBe(false); // headline alone, whitespace body
    expect(
      sectionIsComplete({ type: "section", keep_narrow: false, headline: headline([run("H")]), content: [] }),
    ).toBe(false); // headline, no content node
    expect(
      sectionIsComplete({ type: "section", keep_narrow: false, headline: headline([]), content: [subheading([run("  ")])] }),
    ).toBe(false); // blank subheading
  });
  it("firstIncompleteSectionIndex names the first offending Section, skipping others", () => {
    const incomplete: SectionBlock = { type: "section", keep_narrow: false, headline: headline([]), content: [] };
    const blocks = [complete, { type: "image" } as { type: string }, incomplete];
    expect(firstIncompleteSectionIndex(blocks)).toBe(2);
    expect(firstIncompleteSectionIndex([complete])).toBeNull();
  });
});

// ── BLOCKS-10 — the inline citation-reference ATOM (one caret offset, no content) ─────
//
// A `CiteInline` occupies EXACTLY one offset in the char model (a ZWSP placeholder) and
// coalesces WITHOUT merging, so the explode/coalesce machinery round-trips it intact between
// text runs, `insertCiteRef` splices one (paragraph-only), a delete over its single offset
// removes the whole atom, and typed text next to it is plain (never inherits `cite`).
describe("BLOCKS-10 — inline citation atom", () => {
  it("a cite atom round-trips through explode/coalesce (an insert elsewhere keeps it intact)", () => {
    const withCite = insertCiteRef(paragraph([run("a"), run("b")]), 1, "x"); // "a[cite]b"
    expect(withCite.inlines).toEqual([
      { type: "text", text: "a" },
      { type: "cite", cite_id: "x" },
      { type: "text", text: "b" },
    ]);
    // The atom is one offset: a=0..1, cite=1..2, b=2..3. Typing 'Z' at the end runs the
    // whole explode→coalesce path; the atom must survive unchanged in the middle.
    const after = insertText(withCite, 3, "Z");
    expect(after.inlines).toEqual([
      { type: "text", text: "a" },
      { type: "cite", cite_id: "x" },
      { type: "text", text: "bZ" },
    ]);
  });

  it("insertCiteRef splices an atom at an offset in a paragraph, and NO-OPs on a headline", () => {
    const p = insertCiteRef(paragraph([run("ab")]), 1, "cite-1");
    expect(p.inlines).toEqual([
      { type: "text", text: "a" },
      { type: "cite", cite_id: "cite-1" },
      { type: "text", text: "b" },
    ]);
    // A heading is text-only — insertCiteRef returns the node untouched (identity).
    const h = headline([run("Title")]);
    expect(insertCiteRef(h, 2, "cite-1")).toBe(h);
  });

  it("deleteRange over the atom's single offset removes the WHOLE atom", () => {
    const p = insertCiteRef(paragraph([run("a"), run("b")]), 1, "x"); // [a, cite, b]
    const del = deleteRange(p, 1, 2); // the one offset the atom occupies
    expect(del.inlines).toEqual([{ type: "text", text: "ab" }]);
    expect(nodeText(del)).toBe("ab");
  });

  it("insertText next to an atom does NOT inherit cite (typed text is plain)", () => {
    const p = insertCiteRef(paragraph([run("a")]), 1, "x"); // [a, cite]
    // Caret immediately AFTER the atom (offset 2); the left span is the cite atom, but the
    // inserted char must not inherit `cite` — it lands as a plain text run after the atom.
    const typed = insertText(p, 2, "b");
    expect(typed.inlines).toEqual([
      { type: "text", text: "a" },
      { type: "cite", cite_id: "x" },
      { type: "text", text: "b" },
    ]);
  });
});

// ── CTA content node (ADR-0030 §CTA) ──────────────────────────────────────────
describe("CTA content node", () => {
  it("insertContent('cta') adds an empty cta at the position", () => {
    const s: SectionBlock = { type: "section", keep_narrow: false, headline: headline([]), content: [] };
    const { block, index } = insertContent(s, "cta", 0);
    expect(index).toBe(0);
    expect(block.content![0]).toEqual({ type: "cta", label: "", href: null });
  });

  it("setCta updates the label/href; a non-cta index is a no-op", () => {
    const s: SectionBlock = {
      type: "section", keep_narrow: false,
      headline: headline([]),
      content: [cta(), paragraph([run("body")])],
    };
    const next = setCta(s, 0, { type: "cta", label: "Book", href: "/contact" });
    expect(next.content![0]).toEqual({ type: "cta", label: "Book", href: "/contact" });
    // index 1 is a paragraph — setCta refuses to overwrite it.
    expect(setCta(s, 1, cta("x", "/y"))).toBe(s);
  });

  it("getNode returns undefined at a cta slot (prose ops no-op there)", () => {
    const s: SectionBlock = { type: "section", keep_narrow: false, headline: headline([]), content: [cta("Go", "/x")] };
    expect(getNode(s, contentAddr(0))).toBeUndefined();
    // A text edit addressed at the cta slot changes nothing.
    expect(applyTextEdit(s, contentAddr(0), 0, 0, "insert", "Z").changed).toBe(false);
  });

  it("coercion PRESERVES a cta through the save boundary (never dropped to a paragraph)", () => {
    const stale = [{ type: "section", keep_narrow: false, headline: { inlines: [] }, content: [{ type: "cta", label: "Buy", href: "/p" }] }];
    const [coerced] = coerceSectionBlocks(stale as unknown as SectionBlock[]);
    expect(coerced.content).toEqual([{ type: "cta", label: "Buy", href: "/p" }]);
  });

  it("a CTA section is publish-complete on the cta alone (no headline/prose); an incomplete cta is not", () => {
    const hero: SectionBlock = {
      type: "section", keep_narrow: false,
      headline: headline([]),
      content: [cta("Contact us", "/contact")],
    };
    expect(sectionIsComplete(hero)).toBe(true);
    // A cta missing its destination does not count — and with no headline/prose, incomplete.
    const incomplete: SectionBlock = { ...hero, content: [cta("Contact us", null)] };
    expect(sectionIsComplete(incomplete)).toBe(false);
  });

  it("pruneEmptyOptionals keeps a filled cta and drops a wholly-empty one", () => {
    const s: SectionBlock = {
      type: "section", keep_narrow: false,
      headline: headline([run("H")]),
      content: [cta("Go", "/x"), cta("", null)],
    };
    const pruned = pruneEmptyOptionals(s);
    expect(pruned.content).toEqual([cta("Go", "/x")]);
  });
});

// ── Italic — the second mark (John, 2026-08-01) ───────────────────────────────
//
// The point of every test here is INDEPENDENCE. Bold and italic are separate marks on the
// same run, so the interesting cases are all the ones where applying or removing one must
// leave the other exactly where it was.

describe("toggleMark — italic joins bold in the mark vocabulary", () => {
  const p = () => paragraph([run("hello world")]);

  it("applies em over exactly the selected characters", () => {
    const next = toggleMark(p(), 0, 5, "em");
    expect(next.inlines).toEqual([
      { type: "text", text: "hello", marks: ["em"] },
      { type: "text", text: " world" },
    ]);
  });

  it("toggles OFF when the whole range already carries em", () => {
    const on = toggleMark(p(), 0, 5, "em");
    const off = toggleMark(on, 0, 5, "em");
    // Back to one unmarked run — the split heals, so a toggle round-trip is lossless.
    expect(off.inlines).toEqual([{ type: "text", text: "hello world" }]);
  });

  it("a partially-italic range goes fully italic before it goes plain", () => {
    const half = toggleMark(p(), 0, 3, "em");
    const all = toggleMark(half, 0, 5, "em");
    expect(rangeHasMark(all, 0, 5, "em")).toBe(true);
  });

  it("marks are INDEPENDENT — italic over a bold range keeps the bold", () => {
    const bold = toggleBold(p(), 0, 5, );
    const both = toggleMark(bold, 0, 5, "em");
    expect(rangeHasMark(both, 0, 5, "strong")).toBe(true);
    expect(rangeHasMark(both, 0, 5, "em")).toBe(true);
    // …and removing italic leaves bold behind, rather than clearing the run.
    const boldOnly = toggleMark(both, 0, 5, "em");
    expect(rangeHasMark(boldOnly, 0, 5, "strong")).toBe(true);
    expect(rangeHasMark(boldOnly, 0, 5, "em")).toBe(false);
  });

  it("a run can be bold, italic AND linked at once (link is not a mark)", () => {
    const marked = toggleMark(toggleBold(p(), 0, 5), 0, 5, "em");
    const linked = setLink(marked, 0, 5, "/x");
    expect(rangeHasMark(linked, 0, 5, "strong")).toBe(true);
    expect(rangeHasMark(linked, 0, 5, "em")).toBe(true);
    expect(rangeHref(linked, 0, 5)).toBe("/x");
  });

  it("rangeIsBold is exactly rangeHasMark(strong) — one implementation, two names", () => {
    const bold = toggleBold(p(), 0, 5);
    expect(rangeIsBold(bold, 0, 5)).toBe(rangeHasMark(bold, 0, 5, "strong"));
    // An italic-only run is not bold — the two states never bleed into one another.
    const ital = toggleMark(p(), 0, 5, "em");
    expect(rangeIsBold(ital, 0, 5)).toBe(false);
  });

  it("an empty range no-ops, as it does for bold", () => {
    const same = toggleMark(p(), 3, 3, "em");
    expect(same.inlines).toEqual(p().inlines);
    expect(rangeHasMark(p(), 3, 3, "em")).toBe(false);
  });

  it("a stale draft carrying em keeps it; an out-of-vocabulary mark is stripped", () => {
    // The coercion boundary filters against INLINE_MARKS. Before italic existed this
    // filter named "strong" directly — which would have silently DELETED every italic run
    // on load, with no error anywhere. The vocabulary constant is why it does not.
    const [coerced] = coerceSectionBlocks([
      {
        type: "section", keep_narrow: false,
        headline: { inlines: [{ text: "H" }] },
        content: [
          {
            type: "p",
            inlines: [
              { text: "keep", marks: ["em", "strong"] },
              { text: "drop", marks: ["underline"] },
            ],
          },
        ],
      },
    ] as unknown as { type: string }[]) as unknown as SectionBlock[];
    const runsOut = (coerced.content![0] as { inlines: Inline[] }).inlines;
    expect(runsOut[0].marks).toEqual(["em", "strong"]);
    expect(runsOut[1].marks ?? []).toEqual([]);
  });
});

// ── The bulleted list (John, 2026-08-01) ──────────────────────────────────────
//
// A list is ONE content node holding its own items. These tests pin the two altitudes
// that behaviour lives at: the list as a body unit (it moves and removes whole), and the
// item as an ordinary prose node (every inline command works inside it, unchanged).

describe("+ List — a ul content node whose items are prose", () => {
  const sectionWithList = (): SectionBlock => ({
    type: "section", keep_narrow: false,
    headline: headline([run("H")]),
    content: [list([listItem([run("one")]), listItem([run("two")])])],
  });

  it("insertContent('ul') is born with exactly ONE empty item to type into", () => {
    const { block, index } = insertContent(emptySection(), "ul", 0);
    expect(block.content![index]).toEqual({ type: "ul", items: [{ type: "li", inlines: [] }] });
  });

  it("getNode/setNode address an ITEM, so every inline command reaches a bullet", () => {
    const s = sectionWithList();
    const addr = itemAddr(0, 1);
    expect(nodeText(getNode(s, addr)!)).toBe("two");
    // The whole inline core works on it untouched — this is the payoff of `li` being prose.
    const typed = setNode(s, addr, insertText(getNode(s, addr)!, 3, " lines"));
    expect(nodeText(getNode(typed, addr)!)).toBe("two lines");
    const bolded = setNode(typed, addr, toggleBold(getNode(typed, addr)!, 0, 3));
    expect(rangeIsBold(getNode(bolded, addr)!, 0, 3)).toBe(true);
    const cited = setNode(bolded, addr, insertCiteRef(getNode(bolded, addr)!, 3, "smith-2024"));
    expect((getNode(cited, addr)!.inlines as { type: string }[]).some((i) => i.type === "cite")).toBe(true);
  });

  it("getNode at the LIST's own address is undefined — a container is not prose", () => {
    expect(getNode(sectionWithList(), contentAddr(0))).toBeUndefined();
    // …and an inline edit aimed there is a safe no-op rather than a corruption.
    expect(applyTextEdit(sectionWithList(), contentAddr(0), 0, 0, "insert", "x").changed).toBe(false);
  });

  it("Enter inside a bullet opens the NEXT bullet, carrying the remainder", () => {
    const s = sectionWithList();
    const { block, caret } = splitNode(s, itemAddr(0, 0), 1);
    const items = (block.content![0] as { items: { inlines: unknown[] }[] }).items;
    expect(items.map((i) => nodeText(i as never))).toEqual(["o", "ne", "two"]);
    expect(caret.addr).toEqual(itemAddr(0, 1));
    expect(caret.offset).toBe(0);
  });

  it("Enter on an EMPTY last bullet LEAVES the list — a paragraph opens after it", () => {
    const s: SectionBlock = {
      type: "section", keep_narrow: false,
      headline: headline([run("H")]),
      content: [list([listItem([run("one")]), listItem([])])],
    };
    const { block, caret } = splitNode(s, itemAddr(0, 1), 0);
    // The empty bullet is gone, the list keeps its real item, and the caret is in a NEW
    // paragraph after the list — the door out. Without it, Enter would only ever make
    // another empty bullet and the author would be stuck in the list.
    const [ul, para] = block.content!;
    expect((ul as { items: unknown[] }).items).toHaveLength(1);
    expect(para).toEqual(paragraph([]));
    expect(caret.addr).toEqual(contentAddr(1));
  });

  it("leaving a ONE-bullet list removes the list itself, and the paragraph takes its place", () => {
    const s: SectionBlock = {
      type: "section", keep_narrow: false,
      headline: headline([run("H")]),
      content: [list([listItem([])])],
    };
    const { block, caret } = splitNode(s, itemAddr(0, 0), 0);
    // No empty <ul> is left behind — it would render nothing and be unreachable.
    expect(block.content).toEqual([paragraph([])]);
    expect(caret.addr).toEqual(contentAddr(0));
  });

  it("an empty bullet in the MIDDLE is a gap being typed into, not an exit", () => {
    const s: SectionBlock = {
      type: "section", keep_narrow: false,
      headline: headline([run("H")]),
      content: [list([listItem([run("one")]), listItem([]), listItem([run("three")])])],
    };
    const { block } = splitNode(s, itemAddr(0, 1), 0);
    // Still one list, now with an extra bullet — the bullets below are not dislodged.
    expect(block.content).toHaveLength(1);
    expect((block.content![0] as { items: unknown[] }).items).toHaveLength(4);
  });

  it("removing the LAST item removes the list with it", () => {
    const s: SectionBlock = {
      type: "section", keep_narrow: false,
      headline: headline([run("H")]),
      content: [list([listItem([run("only")])])],
    };
    expect(removeListItem(s, 0, 0).content).toEqual([]);
  });

  it("insertListItem places a bullet at a position and reports where it landed", () => {
    const { block, item } = insertListItem(sectionWithList(), 0, 1, [run("mid")]);
    expect(item).toBe(1);
    expect((block.content![0] as { items: { inlines: unknown[] }[] }).items.map((i) => nodeText(i as never)))
      .toEqual(["one", "mid", "two"]);
  });

  it("the list moves and removes as ONE body unit — bullets travel with it", () => {
    const s: SectionBlock = {
      type: "section", keep_narrow: false,
      headline: headline([run("H")]),
      content: [paragraph([run("before")]), list([listItem([run("a")])])],
    };
    const moved = moveContent(s, 1, "up");
    expect(moved.content![0]).toEqual(list([listItem([run("a")])]));
    expect(removeContent(moved, 0).content).toEqual([paragraph([run("before")])]);
  });

  it("dissolve-on-blur prunes empty bullets, then a list left with none", () => {
    const s: SectionBlock = {
      type: "section", keep_narrow: false,
      headline: headline([run("H")]),
      content: [
        list([listItem([run("kept")]), listItem([]), listItem([run("   ")])]),
        list([listItem([]), listItem([])]),
      ],
    };
    const pruned = pruneEmptyOptionals(s);
    expect(pruned.content).toEqual([list([listItem([run("kept")])])]);
  });

  it("pruning preserves IDENTITY when nothing was empty (no phantom autosave)", () => {
    // pruneEmptyOptionals runs on every blur. A fresh object each time would report a
    // change that isn't one, and the editor would save for clicking away.
    const s = sectionWithList();
    expect(pruneEmptyOptionals(s)).toBe(s);
  });

  it("a non-empty bullet IS body — headline + a list is publishable", () => {
    const s: SectionBlock = {
      type: "section", keep_narrow: false,
      headline: headline([run("What's included")]),
      content: [list([listItem([run("A table for two")])])],
    };
    expect(sectionIsComplete(s)).toBe(true);
    // …and an all-blank list is not body, exactly as an all-blank paragraph is not.
    const blank: SectionBlock = { ...s, content: [list([listItem([run("  ")])])] };
    expect(sectionIsComplete(blank)).toBe(false);
    expect(firstIncompleteSectionIndex([blank])).toBe(0);
  });

  it("pasting several paragraphs into a bullet makes several BULLETS", () => {
    const s = sectionWithList();
    const { block, caret } = applyPaste(s, itemAddr(0, 0), 3, 3, [
      paragraph([run(" first")]),
      paragraph([run("second")]),
      paragraph([run("third")]),
    ]);
    // A `p` cannot live between two `li`, so the tail lands as items in the same list —
    // and the original bullet's suffix rides on the last one.
    expect(block.content).toHaveLength(1);
    expect((block.content![0] as { items: { inlines: unknown[] }[] }).items.map((i) => nodeText(i as never)))
      .toEqual(["one first", "second", "third", "two"]);
    expect(caret.addr).toEqual(itemAddr(0, 2));
  });

  it("paste into a bullet KEEPS its marks (a bullet is rich, not a heading)", () => {
    const s = sectionWithList();
    const { block } = applyPaste(s, itemAddr(0, 0), 3, 3, [
      paragraph([{ type: "text", text: "bold", marks: ["strong"] } as Inline]),
    ]);
    const first = (block.content![0] as { items: { inlines: Inline[] }[] }).items[0];
    expect(first.inlines.some((r) => r.marks?.includes("strong"))).toBe(true);
  });

  it("coercion accepts a stale/odd list and returns a valid one", () => {
    const [coerced] = coerceSectionBlocks([
      {
        type: "section", keep_narrow: false,
        headline: { inlines: [{ text: "H" }] },
        content: [{ type: "ul", items: [{ inlines: [{ text: "a" }] }, "junk", null] }],
      },
    ] as unknown as { type: string }[]) as unknown as SectionBlock[];
    expect(coerced.content![0]).toEqual(list([listItem([run("a")])]));
  });
});


describe("moveListItem — rearranging bullets inside a list (2026-09-10, John)", () => {
  // Lists were the odd one out: moveCitation and moveQuestion had been reordering their own
  // items all along, and a Section's list could only be moved as a whole. The symptom John
  // found was sharper than "missing feature" — with a list as a Section's ONLY content node,
  // both rail arrows were permanently disabled, because they were wired to move the LIST
  // (index 0 of 1) and nothing said so.
  const threeItems = () =>
    list([listItem([{ type: "text" as const, text: "a" }]), listItem([{ type: "text" as const, text: "b" }]), listItem([{ type: "text" as const, text: "c" }])]);

  function withList(): SectionBlock {
    return { ...emptySection(), content: [threeItems()] };
  }

  const texts = (b: SectionBlock) => {
    const l = getList(b, 0);
    return (l?.items ?? []).map((i) => nodeText(i));
  };

  it("moves a middle item up", () => {
    expect(texts(moveListItem(withList(), 0, 1, "up"))).toEqual(["b", "a", "c"]);
  });

  it("moves a middle item down", () => {
    expect(texts(moveListItem(withList(), 0, 1, "down"))).toEqual(["a", "c", "b"]);
  });

  it("is a SWAP, so the list never changes length", () => {
    // The editor restores the caret by following the moved index; a splice that shifted every
    // other item would put the caret on a different bullet than the one the author moved.
    expect(texts(moveListItem(withList(), 0, 0, "down"))).toHaveLength(3);
  });

  it("is a no-op at the first item going up", () => {
    expect(texts(moveListItem(withList(), 0, 0, "up"))).toEqual(["a", "b", "c"]);
  });

  it("is a no-op at the last item going down", () => {
    expect(texts(moveListItem(withList(), 0, 2, "down"))).toEqual(["a", "b", "c"]);
  });

  it("is a no-op on an out-of-range item", () => {
    expect(texts(moveListItem(withList(), 0, 9, "up"))).toEqual(["a", "b", "c"]);
    expect(texts(moveListItem(withList(), 0, -1, "down"))).toEqual(["a", "b", "c"]);
  });

  it("is a no-op when the content node is not a list", () => {
    // Guards the rail: scope can only be "item" when the active node IS a ul, but a model
    // function that quietly mangled a paragraph on a bad address would be a worse defect
    // than a disabled button.
    const para: SectionBlock = { ...emptySection(), content: [paragraph([{ type: "text" as const, text: "p" }])] };
    expect(moveListItem(para, 0, 0, "up")).toEqual(para);
  });

  it("leaves every other content node untouched", () => {
    const block: SectionBlock = {
      ...emptySection(),
      content: [paragraph([{ type: "text" as const, text: "before" }]), threeItems(), paragraph([{ type: "text" as const, text: "after" }])],
    };
    const next = moveListItem(block, 1, 0, "down");
    expect(nodeText(next.content![0])).toBe("before");
    expect(nodeText(next.content![2])).toBe("after");
    expect((getList(next, 1)?.items ?? []).map((i) => nodeText(i))).toEqual(["b", "a", "c"]);
  });
});

describe("BACKLOG-0416 — an author-set anchor survives every normalize pass", () => {
  const base = { type: "section", keep_narrow: false, headline: { type: "h2", inlines: [] }, content: [] };

  it("a well-formed anchor is kept (a save would otherwise erase it)", () => {
    const [s] = coerceSectionBlocks([{ ...base, anchor: "rockstar" } as unknown as SectionBlock]);
    expect((s as SectionBlock).anchor).toBe("rockstar");
  });

  it("no anchor → no key (the stored bytes stay what they were)", () => {
    const [s] = coerceSectionBlocks([base as unknown as SectionBlock]);
    expect("anchor" in (s as object)).toBe(false);
  });

  it.each(["", "Rockstar", "tlr-main", "two words", null, 7])(
    "a value the API would refuse (%s) is dropped, never sent",
    (bad) => {
      const [s] = coerceSectionBlocks([{ ...base, anchor: bad } as unknown as SectionBlock]);
      expect("anchor" in (s as object)).toBe(false);
    },
  );
});
