// BACKLOG-0340 — the content table and the callout through the REAL page pipeline: a cite in a
// table cell or a callout reaches its reference, numbers from the one citation map, carries
// the first-occurrence anchor in render order, and earns its source a back-link.
//
// Drives `renderPage` through a mocked global fetch (the render-page.server.test.ts harness,
// trimmed to what Blocks mode reads), so the assembled body is the shipped code path.

import { afterEach, describe, expect, it, vi } from "vitest";

import { renderPage } from "./render-page.server";
import type { components } from "./api/types.gen";

type PageRead = components["schemas"]["PageRead"];
type PageBlock = NonNullable<PageRead["blocks"]>[number];

function installFetch(page: PageRead) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/tags")) return new Response("[]", { status: 200 });
      if (url.includes("/api/site-settings")) return new Response("not found", { status: 404 });
      return new Response(JSON.stringify(page), { status: 200 });
    }),
  );
}

const page = (blocks: PageBlock[]): PageRead => ({
  id: "00000000-0000-0000-0000-000000000340",
  slug: "toolkit",
  title: "The Menopause Toolkit",
  parent_slug: null,
  sort_order: 1,
  is_home: false,
  page_mode: "navigation",
  nav_area: "header",
  status: "published",
  created_at: "2026-10-04T00:00:00Z",
  updated_at: "2026-10-04T00:00:00Z",
  html: "",
  js: "",
  scss: "",
  content_mode: "blocks",
  blocks,
  layout: "child",
  hero_layout: "simple_text",
  feeds: [],
  galleries: [],
  children: [],
  tags: [],
});

const req = () => new Request("https://clienttest.example/toolkit");
const text = (t: string) => ({ type: "text" as const, text: t });
const cite = (cid: string) => ({ type: "cite" as const, cite_id: cid });

const citations: PageBlock = {
  type: "citations",
  citations: [
    { type: "citation", cid: "ref-1", title: "NAMS 2023", url: "https://doi.org/1" },
    { type: "citation", cid: "ref-2", title: "NICE NG23", url: "https://nice.org.uk/ng23" },
  ],
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("(b) table — through the page pipeline", () => {
  const table: PageBlock = {
    type: "table",
    caption: "Options at a glance",
    columns: ["Option", "Evidence"],
    row_headers: true,
    density: "default",
    rows: [
      { cells: [{ inlines: [text("Hormone therapy")] }, { inlines: [text("Strong"), cite("ref-2")] }] },
      { cells: [{ inlines: [text("CBT")] }, { inlines: [] }] },
    ],
  };

  it("renders the captioned, scoped table with phone labels", async () => {
    installFetch(page([table, citations]));
    const { html } = await renderPage("http://api", "toolkit", req());
    expect(html).toContain('<table class="tlr-ctable" role="table"><caption>Options at a glance</caption>');
    expect(html).toContain('<th scope="col" role="columnheader">Option</th><th scope="col" role="columnheader">Evidence</th>');
    expect(html).toContain('<th scope="row" role="rowheader">Hormone therapy</th>');
    expect(html).toContain('<td role="cell" data-label="Evidence"></td>'); // a blank cell is kept
  });

  it("a cite in a cell reaches its reference, numbered by the citations list, with a back-link", async () => {
    installFetch(page([table, citations]));
    const { html } = await renderPage("http://api", "toolkit", req());
    expect(html).toContain('<sup class="tlr-cite-ref" id="cite-ref-ref-2"><a href="#cite-ref-2">[2]</a></sup>');
    expect(html).toContain('class="tlr-cite-back" href="#cite-ref-ref-2"');
  });
});

describe("(c) callout — through the page pipeline", () => {
  const callout: PageBlock = {
    type: "callout",
    title: "How to use your test results",
    content: [
      { type: "ol", items: [{ type: "li", inlines: [text("Bring them to a clinician"), cite("ref-1")] }] },
      { type: "ul", items: [{ type: "li", inlines: [text("Re-test only when it matters")] }] },
    ],
  };

  it("renders a named aside at the measure, its body through the section emitter", async () => {
    installFetch(page([callout, citations]));
    const { html } = await renderPage("http://api", "toolkit", req());
    expect(html).toContain(
      '<aside class="tlr-callout" aria-label="How to use your test results"><p class="tlr-callout-title">How to use your test results</p><ol class="tlr-section-list">',
    );
    expect(html).toContain('<ul class="tlr-section-list"><li>Re-test only when it matters</li></ul></aside>');
  });

  it("a cite in a callout reaches its reference with a back-link", async () => {
    installFetch(page([callout, citations]));
    const { html } = await renderPage("http://api", "toolkit", req());
    expect(html).toContain('id="cite-ref-ref-1"><a href="#cite-ref-1">[1]</a></sup>');
    expect(html).toContain('class="tlr-cite-back" href="#cite-ref-ref-1"');
  });

  it("the first-occurrence anchor follows render order across a callout and a table", async () => {
    const table: PageBlock = {
      type: "table",
      caption: "Again",
      columns: ["Source"],
      row_headers: false,
      density: "default",
      rows: [{ cells: [{ inlines: [cite("ref-1")] }] }],
    };
    installFetch(page([callout, table, citations]));
    const { html } = await renderPage("http://api", "toolkit", req());
    expect(html.match(/id="cite-ref-ref-1"/g)).toHaveLength(1); // exactly one anchor, in the callout
    expect(html.indexOf('id="cite-ref-ref-1"')).toBeLessThan(html.indexOf("<caption>Again</caption>"));
  });
});

describe("cites across a paragraph, an ol, a table cell and a callout number in first-appearance order", () => {
  it("each marker shows its source's number, numbers rise in document order, one anchor per cid", async () => {
    const cits: PageBlock = {
      type: "citations",
      citations: ["ref-1", "ref-2", "ref-3", "ref-4"].map((cid, i) => ({
        type: "citation" as const,
        cid,
        title: `Source ${i + 1}`,
        url: `https://example.org/${i + 1}`,
      })),
    };
    const blocks: PageBlock[] = [
      {
        type: "section",
        keep_narrow: false,
        headline: { type: "h2", inlines: [{ text: "Head" }] },
        content: [
          { type: "p", inlines: [text("Para"), cite("ref-1")] },
          { type: "ol", items: [{ type: "li", inlines: [text("Step"), cite("ref-2")] }] },
        ],
      },
      {
        type: "table",
        caption: "T",
        columns: ["A"],
        row_headers: false,
        density: "default",
        rows: [{ cells: [{ inlines: [text("Cell"), cite("ref-3"), cite("ref-1")] }] }],
      },
      { type: "callout", title: "C", content: [{ type: "p", inlines: [text("Box"), cite("ref-4"), cite("ref-2")] }] },
      cits,
    ];
    installFetch(page(blocks));
    const { html } = await renderPage("http://api", "toolkit", req());
    const markers = [...html.matchAll(/<sup class="tlr-cite-ref"( id="cite-ref-([a-z0-9-]+)")?><a href="#cite-([a-z0-9-]+)">\[(\d+)\]/g)];
    expect(markers.map((m) => m[4])).toEqual(["1", "2", "3", "1", "4", "2"]);
    // First appearances rise 1, 2, 3, 4 with no jump back; only first appearances carry the id.
    expect(markers.filter((m) => m[1]).map((m) => m[4])).toEqual(["1", "2", "3", "4"]);
    for (const cid of ["ref-1", "ref-2", "ref-3", "ref-4"]) {
      expect(html.match(new RegExp(`id="cite-ref-${cid}"`, "g"))).toHaveLength(1);
      expect(html).toContain(`class="tlr-cite-back" href="#cite-ref-${cid}"`);
    }
  });
});

describe("the generic referenced-cids walk keeps the old shapes and closes the FAQ gap (0340 review)", () => {
  it("a source cited ONLY in an FAQ answer gets its back-arrow", async () => {
    installFetch(
      page([
        {
          type: "faq",
          title: "FAQs",
          questions: [
            {
              type: "question",
              prompt: [{ text: "Do I need a blood test?" }],
              answer: [{ type: "p", inlines: [text("Usually not."), cite("ref-2")] }],
            },
          ],
        },
        citations,
      ]),
    );
    const { html } = await renderPage("http://api", "toolkit", req());
    expect(html).toContain('id="cite-ref-ref-2"');
    expect(html).toContain('class="tlr-cite-back" href="#cite-ref-ref-2"');
    expect(html).not.toContain('href="#cite-ref-ref-1"'); // uncited source: no arrow to nowhere
  });

  it("a cite in a bulleted list item still earns its back-arrow (the existing ul shape)", async () => {
    installFetch(
      page([
        {
          type: "section",
          keep_narrow: false,
          headline: { type: "h2", inlines: [{ text: "Head" }] },
          content: [{ type: "ul", items: [{ type: "li", inlines: [text("Bullet"), cite("ref-1")] }] }],
        },
        citations,
      ]),
    );
    const { html } = await renderPage("http://api", "toolkit", req());
    expect(html).toContain('<ul class="tlr-section-list"><li>Bullet<sup class="tlr-cite-ref" id="cite-ref-ref-1">');
    expect(html).toContain('class="tlr-cite-back" href="#cite-ref-ref-1"');
    expect(html).not.toContain('href="#cite-ref-ref-2"');
  });
});
