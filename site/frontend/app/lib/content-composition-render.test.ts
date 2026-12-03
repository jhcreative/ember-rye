// BACKLOG-0340 — the numbered list, the content table and the callout, rendered.
//
// Render-unit (a tree in, an HTML string out — the section-render.test.ts pattern). Each
// describe is the red-first evidence for one piece of "Done looks like" #5: the markup, the
// escaping, and a cite reaching its reference.

import { describe, expect, it } from "vitest";

import { renderSection } from "./section-render";
import { renderTable } from "./content-table-render";
import { renderCallout } from "./callout-render";
import type { components } from "./api/types.gen";

type SectionBlock = components["schemas"]["SectionBlock"];

const text = (t: string) => ({ type: "text" as const, text: t });
const cite = (cid: string) => ({ type: "cite" as const, cite_id: cid });

describe("(a) ol — a numbered list renders as a real <ol>", () => {
  const section = (items: SectionBlock["content"]): SectionBlock => ({
    type: "section",
    keep_narrow: false,
    content: items,
  });

  it("emits <ol> with one <li> per non-empty item, in order", () => {
    const html = renderSection(
      section([
        {
          type: "ol",
          items: [
            { type: "li", inlines: [text("Bring your results")] },
            { type: "li", inlines: [] },
            { type: "li", inlines: [text("Re-test only when it matters")] },
          ],
        },
      ]),
    );
    expect(html).toContain(
      '<ol class="tlr-section-list"><li>Bring your results</li><li>Re-test only when it matters</li></ol>',
    );
    expect(html).not.toContain("<ul");
  });

  it("an all-empty numbered list renders nothing (PQ-5)", () => {
    const html = renderSection(
      section([{ type: "ol", items: [{ type: "li", inlines: [text("   ")] }] }]),
    );
    expect(html).not.toContain("<ol");
  });

  it("escapes item text and numbers a cite in an item", () => {
    const html = renderSection(
      section([
        { type: "ol", items: [{ type: "li", inlines: [text("<b>x</b>"), cite("ref-1")] }] },
      ]),
      undefined,
      new Map([["ref-1", 1]]),
      new Set(),
    );
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(html).toContain('<sup class="tlr-cite-ref" id="cite-ref-ref-1"><a href="#cite-ref-1">[1]</a></sup>');
  });

  it("a bulleted list is still a <ul> (ul untouched)", () => {
    const html = renderSection(
      section([{ type: "ul", items: [{ type: "li", inlines: [text("a")] }] }]),
    );
    expect(html).toContain('<ul class="tlr-section-list"><li>a</li></ul>');
  });
});

describe("(b) table — render unit: semantics, escaping, honest empty", () => {
  type TableBlock = components["schemas"]["TableBlock"];
  const table = (over: Partial<TableBlock> = {}): TableBlock => ({
    type: "table",
    caption: "Options",
    columns: ["Option", "Evidence"],
    row_headers: false,
    density: "default",
    rows: [{ cells: [{ inlines: [text("HRT")] }, { inlines: [text("Strong")] }] }],
    ...over,
  });

  // BACKLOG-0371 — four or more columns take the wide column, by count (RSB canon §8).
  it("a table of three or fewer columns keeps the reading measure", () => {
    for (const n of [2, 3]) {
      const html = renderTable(table({ columns: Array.from({ length: n }, (_, i) => `C${i}`), rows: [] }));
      expect(html).toContain('<div class="tlr-ctable-wrap"><table');
      expect(html).not.toContain("tlr-layout-wide");
    }
  });

  it("a table of four or more columns may fill a wide page, but never widens the page itself", () => {
    for (const n of [4, 6, 8]) {
      const html = renderTable(table({ columns: Array.from({ length: n }, (_, i) => `C${i}`), rows: [] }));
      expect(html).toContain('<div class="tlr-ctable-wrap tlr-ctable-wrap--wide"><table');
      expect(html).not.toContain("tlr-layout-wide"); // John: the table respects the page's width
    }
  });

  it("without row headers every body cell is a <td> with its column's label", () => {
    const html = renderTable(table());
    expect(html).toContain('<td role="cell" data-label="Option">HRT</td><td role="cell" data-label="Evidence">Strong</td>');
    expect(html).not.toContain('scope="row"');
  });

  it("with row headers the first cell is <th scope=row> and carries no label", () => {
    const html = renderTable(table({ row_headers: true }));
    expect(html).toContain('<th scope="row" role="rowheader">HRT</th><td role="cell" data-label="Evidence">');
  });

  it.each([
    "<script>alert(1)</script>",
    '"><img src=x onerror=alert(1)>',
    "' onmouseover='alert(1)",
  ])("escapes %s in caption, header, data-label and cell", (evil) => {
    const html = renderTable(
      table({ caption: evil, columns: [evil, "b"], rows: [{ cells: [{ inlines: [text(evil)] }, { inlines: [] }] }] }),
    );
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    expect(html).not.toMatch(/data-label="[^"]*"[^>]*onmouseover/);
    expect(html).toContain(`<caption>${evil.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;")}</caption>`);
  });

  it("an unsafe link in a cell fails closed to its text", () => {
    const html = renderTable(
      table({ rows: [{ cells: [{ inlines: [{ type: "text", text: "x", href: "javascript:alert(1)" }] }, { inlines: [] }] }] }),
    );
    expect(html).not.toContain("javascript:");
    expect(html).toContain(">x</td>");
  });

  it("a blank / whitespace caption or no columns renders nothing (PQ-5 backstop)", () => {
    expect(renderTable(table({ caption: "   " }))).toBe("");
    expect(renderTable(table({ columns: [] }))).toBe("");
  });

  it("a short row renders an empty cell rather than shifting values", () => {
    const html = renderTable(table({ rows: [{ cells: [{ inlines: [text("only")] }] }] }));
    expect(html).toContain('<td role="cell" data-label="Evidence"></td>');
  });
});

describe("(c) callout — render unit: landmark, escaping, honest empty", () => {
  type CalloutBlock = components["schemas"]["CalloutBlock"];
  const callout = (over: Partial<CalloutBlock> = {}): CalloutBlock => ({
    type: "callout",
    title: "Questions to ask",
    content: [{ type: "ul", items: [{ type: "li", inlines: [text("Am I a candidate?")] }] }],
    ...over,
  });

  it("is an aside named by its title, the title a <p>, never a heading", () => {
    const html = renderCallout(callout());
    expect(html).toBe(
      '<aside class="tlr-callout" aria-label="Questions to ask"><p class="tlr-callout-title">Questions to ask</p><ul class="tlr-section-list"><li>Am I a candidate?</li></ul></aside>',
    );
    expect(html).not.toMatch(/<h[1-6]/);
  });

  it.each(["<script>alert(1)</script>", '"><svg onload=alert(1)>'])("escapes %s in the title and its aria-label", (evil) => {
    const html = renderCallout(callout({ title: evil }));
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<svg");
    expect(html).toContain("&lt;");
  });

  it("an unsafe link in the body fails closed to its text", () => {
    const html = renderCallout(
      callout({ content: [{ type: "p", inlines: [{ type: "text", text: "x", href: "javascript:alert(1)" }] }] }),
    );
    expect(html).not.toContain("javascript:");
  });

  it("no title, a blank title, or a body with no visible text renders nothing", () => {
    expect(renderCallout(callout({ title: "  " }))).toBe("");
    expect(renderCallout(callout({ content: [] }))).toBe("");
    expect(renderCallout(callout({ content: [{ type: "p", inlines: [text("   ")] }] }))).toBe("");
  });
});

// BACKLOG-0372 — a floated figure keeps its caption, in the one caption voice.
describe("renderSection — the float's caption (BACKLOG-0372)", () => {
  const withFigure = (caption?: string): SectionBlock => ({
    type: "section",
    keep_narrow: false,
    image: {
      type: "figure",
      media_id: "7b6f1c2e-0a1b-4c3d-8e5f-9a0b1c2d3e4f",
      alt: "A plate",
      placement: "float-right",
      float_width: 400,
      ...(caption === undefined ? {} : { caption }),
    },
    content: [{ type: "p", inlines: [{ type: "text", text: "Prose." }] }],
  });

  it("renders the caption as a <figcaption> after the image, inside the float", () => {
    const html = renderSection(withFigure("Federico Zandomeneghi, 1890."));
    expect(html).toMatch(
      /<figure class="tlr-section-figure tlr-float-right"[^>]*><img [^>]*\/><figcaption class="tlr-section-figure-caption">Federico Zandomeneghi, 1890\.<\/figcaption><\/figure>/,
    );
  });

  it("no caption, or a blank one, renders no <figcaption> (a v1.0.3 figure is unchanged)", () => {
    for (const c of [undefined, "", "   "]) {
      expect(renderSection(withFigure(c))).not.toContain("figcaption");
    }
  });

  it("escapes the caption", () => {
    expect(renderSection(withFigure("<script>x</script>"))).toContain("&lt;script&gt;");
  });
});
