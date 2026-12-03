// BACKLOG-0452 — copy, cut and paste a paragraph with its citations. Pure, no jsdom: the round
// trip, the remap for the same page / a page with the source / a page without it, the URL key,
// and Jen's crafted-payload corpus against the gate (AC-5). Red before 0452: the module did not
// exist, and every marker dropped on paste (sanitizePaste keeps no cite atom).
import { describe, expect, it } from "vitest";

import type { Citation } from "./citations-block";
import {
  TAILOR_SECTION_MIME,
  clipHasCites,
  keepKnownCites,
  parseTailorClip,
  pasteFromClip,
  readableClip,
  remapClip,
  serializeClip,
  sourceKey,
  withSources,
} from "./section-clipboard";
import { sanitizePaste } from "./section-paste";
import type { Paragraph } from "./section-model";

const smith: Citation = {
  type: "citation",
  cid: "smith-2024",
  title: "Smith 2024",
  url: "https://example.com/smith",
  note: null,
};
const jones: Citation = {
  type: "citation",
  cid: "jones",
  title: "Jones, no link",
  url: null,
  note: "p. 4",
};
const para = (...inlines: unknown[]): Paragraph =>
  ({ type: "p", inlines }) as Paragraph;
const cited = [
  para(
    { type: "text", text: "Hemp is " },
    { type: "text", text: "full spectrum", marks: ["strong"] },
    {
      type: "cite",
      cite_id: "smith-2024",
    } as never,
  ),
  para(
    { type: "text", text: "See " },
    { type: "text", text: "this", href: "https://example.com/x" },
    {
      type: "cite",
      cite_id: "jones",
    } as never,
  ),
];

describe("section clipboard — the round trip (AC-1)", () => {
  it("the Tailor flavour carries the runs, the cite atoms and each cited source's record", () => {
    const raw = serializeClip(cited, [
      smith,
      jones,
      { cid: "unused", title: "Not cited" },
    ]);
    const clip = parseTailorClip(raw)!;
    expect(clip.paragraphs).toEqual(cited);
    expect(clip.citations.map((c) => c.cid)).toEqual(["smith-2024", "jones"]); // only what is cited
    expect(clip.citations[1]).toEqual(jones);
    expect(TAILOR_SECTION_MIME).toBe("application/x-tailor-section+json");
  });

  it("the readable flavours show each marker as [n], numbered by the page's source order", () => {
    const { html, text } = readableClip(cited, [jones, smith]);
    expect(text).toBe("Hemp is full spectrum[2]\n\nSee this[1]");
    expect(html).toBe(
      '<p>Hemp is <strong>full spectrum</strong>[2]</p><p>See <a href="https://example.com/x">this</a>[1]</p>',
    );
  });
});

describe("section clipboard — the remap (AC-2, AC-3, AC-4)", () => {
  const clip = () => parseTailorClip(serializeClip(cited, [smith, jones]))!;

  it("the same page: every marker keeps its source and nothing is added", () => {
    const { paragraphs, add } = remapClip(clip(), [smith, jones]);
    expect(add).toEqual([]);
    expect(paragraphs).toEqual(cited);
  });

  it("a page that has the source under another cid: reused by URL, then by title when there is no URL", () => {
    const theirs = [
      {
        cid: "s-1",
        title: "Smith (2024)",
        url: "http://www.example.com/smith/",
      },
      { cid: "j-1", title: "jones, NO link ", url: null },
    ];
    const { paragraphs, add } = remapClip(clip(), theirs);
    expect(add).toEqual([]);
    expect(paragraphs[0].inlines?.at(-1)).toEqual({
      type: "cite",
      cite_id: "s-1",
    });
    expect(paragraphs[1].inlines?.at(-1)).toEqual({
      type: "cite",
      cite_id: "j-1",
    });
  });

  it("a page without the source: it is added, and its cid is kept unless the page uses it already", () => {
    const { paragraphs, add } = remapClip(
      clip(),
      [
        {
          cid: "jones",
          title: "A different source",
          url: "https://other.test",
        },
      ],
      () => "minted-1",
    );
    expect(add.map((c) => c.cid)).toEqual(["smith-2024", "minted-1"]);
    expect(add[1].title).toBe("Jones, no link");
    expect(paragraphs[1].inlines?.at(-1)).toEqual({
      type: "cite",
      cite_id: "minted-1",
    });
  });

  it("a marker whose record did not travel points nowhere and is dropped, never left dangling", () => {
    const partial = parseTailorClip(
      JSON.stringify({ v: 1, paragraphs: cited, citations: [smith] }),
    )!;
    const { paragraphs } = remapClip(partial, []);
    expect(paragraphs[1].inlines).toEqual([
      { type: "text", text: "See " },
      { type: "text", text: "this", href: "https://example.com/x" },
    ]);
  });

  it("an editor that cannot add sources keeps only the markers the page already has", () => {
    expect(
      keepKnownCites(cited, [smith])[1].inlines?.some(
        (i) => (i as { type?: string }).type === "cite",
      ),
    ).toBe(false);
    expect(clipHasCites(cited)).toBe(true);
  });

  it("into a heading: no marker survives that points at a source the paste did not add (the v1.1.4 cold review)", () => {
    // Two paragraphs into an h2: the first is flattened into the heading, the rest go in as
    // paragraphs. The page has Smith but not Jones, and a heading adopts no sources.
    const clip = parseTailorClip(serializeClip(cited, [smith, jones]))!;
    const out = pasteFromClip(clip, [smith], {
      adoptsSources: true,
      intoHeading: true,
    });
    expect(out.citesDropped).toBe(true);
    expect(out.add).toEqual([]);
    const ids = out.paragraphs.flatMap((p) =>
      (p.inlines ?? []).flatMap((i) =>
        (i as { type?: string }).type === "cite"
          ? [(i as { cite_id: string }).cite_id]
          : [],
      ),
    );
    expect(ids.every((id) => id === "smith-2024")).toBe(true);
    // A body slot adopts the missing source instead, and keeps both markers.
    const body = pasteFromClip(clip, [smith], {
      adoptsSources: true,
      intoHeading: false,
    });
    expect(body.citesDropped).toBe(false);
    expect(body.add.map((c) => c.cid)).toEqual(["jones"]);
  });

  it("sources join the first Citations block, or a new one in the last slot; a cut adds and removes nothing", () => {
    const blocks = [
      { type: "section" },
      { type: "citations", title: "Sources", citations: [jones] },
      { type: "section" },
    ];
    expect(
      (withSources(blocks, [smith])[1] as { citations: Citation[] }).citations,
    ).toEqual([jones, smith]);
    const none = withSources([{ type: "section" }], [smith]);
    expect(none.at(-1)).toEqual({
      type: "citations",
      title: "Sources",
      citations: [smith],
    });
    expect(withSources(blocks, [])).toBe(blocks);
  });

  it("the source key ignores scheme, www, a trailing slash and a fragment; a title key without a URL", () => {
    expect(sourceKey({ url: "HTTPS://www.Example.com/a/#x" })).toBe(
      sourceKey({ url: "http://example.com/a" }),
    );
    expect(sourceKey({ url: null, title: "  Jones " })).toBe("t:jones");
  });
});

describe("section clipboard — the gate (AC-5, Jen's corpus)", () => {
  const ok = {
    v: 1,
    paragraphs: [{ type: "p", inlines: [{ type: "text", text: "fine" }] }],
    citations: [],
  };
  const variant = (
    patch: (d: typeof ok & Record<string, unknown>) => unknown,
  ) => {
    const d = JSON.parse(JSON.stringify(ok));
    const out = patch(d) ?? d;
    return JSON.stringify(out);
  };

  it("accepts the minimal valid clip", () => {
    expect(parseTailorClip(JSON.stringify(ok))).not.toBeNull();
  });

  it.each([
    ["not JSON", "<p>hi</p>"],
    ["an unknown version", variant((d) => ({ ...d, v: 2 }))],
    ["an extra top-level key", variant((d) => ({ ...d, html: "<script>" }))],
    ["no paragraphs", variant((d) => ({ ...d, paragraphs: [] }))],
    [
      "a heading",
      variant((d) => ({
        ...d,
        paragraphs: [{ type: "h2", inlines: [{ type: "text", text: "x" }] }],
      })),
    ],
    [
      "a figure",
      variant((d) => ({
        ...d,
        paragraphs: [{ type: "figure", media_id: "x" }],
      })),
    ],
    [
      "a run typed as something else",
      variant((d) => ({
        ...d,
        paragraphs: [
          { type: "p", inlines: [{ type: "html", text: "<b>x</b>" }] },
        ],
      })),
    ],
    [
      "an unknown mark",
      variant((d) => ({
        ...d,
        paragraphs: [
          { type: "p", inlines: [{ type: "text", text: "x", marks: ["u"] }] },
        ],
      })),
    ],
    [
      "a javascript: href",
      variant((d) => ({
        ...d,
        paragraphs: [
          {
            type: "p",
            inlines: [{ type: "text", text: "x", href: "javascript:alert(1)" }],
          },
        ],
      })),
    ],
    [
      "a data: href",
      variant((d) => ({
        ...d,
        paragraphs: [
          {
            type: "p",
            inlines: [{ type: "text", text: "x", href: "data:text/html,<b>" }],
          },
        ],
      })),
    ],
    [
      "a style attribute on a run",
      variant((d) => ({
        ...d,
        paragraphs: [
          {
            type: "p",
            inlines: [{ type: "text", text: "x", style: "color:red" }],
          },
        ],
      })),
    ],
    [
      "a cite id that is not slug-shaped",
      variant((d) => ({
        ...d,
        paragraphs: [
          { type: "p", inlines: [{ type: "cite", cite_id: "<img src=x>" }] },
        ],
      })),
    ],
    [
      "a cite with an extra key",
      variant((d) => ({
        ...d,
        paragraphs: [
          { type: "p", inlines: [{ type: "cite", cite_id: "a", n: 1 }] },
        ],
      })),
    ],
    [
      "a citation with a javascript: url",
      variant((d) => ({
        ...d,
        citations: [{ cid: "a", title: "t", url: "javascript:x" }],
      })),
    ],
    [
      "a citation with a mailto url (a source is a public link)",
      variant((d) => ({
        ...d,
        citations: [{ cid: "a", title: "t", url: "mailto:a@b.c" }],
      })),
    ],
    [
      "an oversized title",
      variant((d) => ({
        ...d,
        citations: [{ cid: "a", title: "x".repeat(301), url: null }],
      })),
    ],
    [
      "an oversized note",
      variant((d) => ({
        ...d,
        citations: [{ cid: "a", title: "t", note: "x".repeat(501) }],
      })),
    ],
    [
      "a citation with an extra key",
      variant((d) => ({
        ...d,
        citations: [{ cid: "a", title: "t", onclick: "x" }],
      })),
    ],
    [
      "too many paragraphs",
      variant((d) => ({
        ...d,
        paragraphs: Array.from({ length: 501 }, () => ({
          type: "p",
          inlines: [],
        })),
      })),
    ],
    [
      "too many citations",
      variant((d) => ({
        ...d,
        citations: Array.from({ length: 101 }, (_, i) => ({
          cid: `c${i}`,
          title: "t",
        })),
      })),
    ],
    [
      "a prototype key",
      '{"v":1,"paragraphs":[{"type":"p","inlines":[{"text":"x","__proto__":{"admin":true}}]}],"citations":[]}',
    ],
  ])("refuses %s, so the paste takes the HTML path", (_name, raw) => {
    expect(parseTailorClip(raw)).toBeNull();
  });

  it("foreign HTML is unchanged: no cite atom is ever made from HTML (AC-6)", () => {
    const out = sanitizePaste(
      '<p>Claim<sup><a href="#cite-1">[1]</a></sup> <span data-cite="smith">x</span></p>',
    );
    expect(JSON.stringify(out)).not.toContain('"cite"');
  });
});
