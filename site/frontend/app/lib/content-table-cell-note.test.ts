// BACKLOG-0374 — a table cell opens a side panel, natively. Render-unit (a tree in, an HTML
// string out). Red first on v1.0.4: a cell's `note` was ignored, so no button and no mount.
//
// What is pinned: the real <button data-tlr-opens> in the cell (and the JS-off link beside it),
// the ALT-03 side-panel mount after the table from escaped data, NO id or for inside a mount
// (its HTML is copied into the panel, so it exists twice), cite numbering and the one
// first-reference anchor in render order, and a table without notes rendering byte-for-byte
// as before.

import { describe, expect, it } from "vitest";

import { renderTable } from "./content-table-render";
import type { components } from "./api/types.gen";

type TableBlock = components["schemas"]["TableBlock"];
type CellNote = components["schemas"]["CellNote"];

const text = (t: string) => ({ type: "text" as const, text: t });
const cite = (cid: string) => ({ type: "cite" as const, cite_id: cid });
const note = (over: Partial<CellNote> = {}): CellNote => ({
  label: "Details",
  title: "Fezolinetant, elinzanetant",
  content: [
    { type: "p", inlines: [text("Two non-hormonal prescriptions.")] },
    { type: "ul", items: [{ type: "li", inlines: [text("Liver tests first."), cite("r2")] }] },
  ],
  ...over,
});
const table = (rows: TableBlock["rows"]): TableBlock => ({
  type: "table",
  caption: "Options",
  columns: ["Option", "Watch for"],
  row_headers: true,
  density: "default",
  rows,
});

const withNote = table([
  { cells: [{ inlines: [text("Fezolinetant"), cite("r1")] }, { inlines: [text("Liver tests")], note: note() }] },
  { cells: [{ inlines: [text("SSRIs")] }, { inlines: [text("Nausea"), cite("r2")] }] },
]);

const cites = () => new Map([["r1", 1], ["r2", 2]]);

describe("a cell note", () => {
  it("puts a real button in the cell, named for its panel, beside the JS-off link", () => {
    const html = renderTable(withNote, cites(), new Set());
    expect(html).toContain(
      '<td role="cell" data-label="Watch for">Liver tests' +
        '<span class="tlr-cite-anchor" id="cite-ref-r2"></span>' +
        '<button type="button" class="tlr-cell-note-trigger" data-tlr-opens="tlr-note-0-0-1" ' +
        'aria-haspopup="dialog" aria-label="Details: Fezolinetant, elinzanetant">Details</button>' +
        '<a class="tlr-cell-note-link" href="#tlr-note-0-0-1" aria-label="Details: Fezolinetant, elinzanetant">Details</a>' +
        "</td>",
    );
  });

  it("mounts the side panel after the table, its words visible there until JS takes them", () => {
    const html = renderTable(withNote, cites(), new Set());
    const after = html.slice(html.indexOf("</table></div>") + "</table></div>".length);
    expect(after).toBe(
      '<div class="tlr-ctable-notes">' +
        '<div class="tlr-ctable-note" id="tlr-note-0-0-1">' +
        '<p class="tlr-ctable-note-title">Fezolinetant, elinzanetant</p>' +
        '<div data-tlr-primitive="side-panel" data-tlr-id="tlr-note-0-0-1" ' +
        "data-tlr-props='{&quot;title&quot;:&quot;Fezolinetant, elinzanetant&quot;,&quot;titleTransform&quot;:&quot;none&quot;}'>" +
        '<div class="tlr-cell-note-body"><p>Two non-hormonal prescriptions.</p>' +
        '<ul class="tlr-section-list"><li>Liver tests first.<sup class="tlr-cite-ref"><a href="#cite-r2">[2]</a></sup></li></ul>' +
        "</div></div></div></div>",
    );
  });

  it("no id and no for inside a mount: its HTML is copied into the panel", () => {
    const html = renderTable(withNote, cites(), new Set());
    const mounts = [...html.matchAll(/<div data-tlr-primitive="side-panel"[^>]*>([\s\S]*?)<\/div><\/div><\/div>/g)];
    expect(mounts).toHaveLength(1);
    for (const [, inner] of mounts) {
      expect(inner).not.toMatch(/\sid=/);
      expect(inner).not.toMatch(/\sfor=/);
    }
  });

  it("numbers cites in render order: the note's first reference anchors in its cell, once", () => {
    const seen = new Set<string>();
    const html = renderTable(withNote, cites(), seen);
    expect(html.match(/id="cite-ref-r1"/g)).toHaveLength(1); // the first cell's own sup
    expect(html.match(/id="cite-ref-r2"/g)).toHaveLength(1); // the anchor beside the trigger
    expect(html).toContain('<td role="cell" data-label="Watch for">Nausea<sup class="tlr-cite-ref"><a href="#cite-r2">[2]</a></sup></td>');
    expect([...seen]).toEqual(["r1", "r2"]);
  });

  it("a cid already anchored above the table gets no second anchor", () => {
    const html = renderTable(withNote, cites(), new Set(["r2"]));
    expect(html).not.toContain('id="cite-ref-r2"');
  });

  it("escapes the label, the title (in text and in the props JSON) and the body", () => {
    const evil = `<img src=x onerror="a()">'&`;
    const html = renderTable(
      table([
        {
          cells: [
            { inlines: [text("x")] },
            { inlines: [], note: note({ label: evil, title: evil, content: [{ type: "p", inlines: [text(evil)] }] }) },
          ],
        },
      ]),
    );
    expect(html).not.toContain("<img");
    expect(html).not.toContain(`'&`);
    expect(html).toContain("&lt;img src=x onerror=&quot;a()&quot;&gt;&#39;&amp;");
    const props = html.match(/data-tlr-props='([^']*)'/)![1];
    const decoded = props.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    expect(JSON.parse(decoded)).toEqual({ title: evil, titleTransform: "none" });
  });

  it("ids are per table on the page and per cell", () => {
    const html = renderTable(
      table([
        { cells: [{ inlines: [text("a")], note: note() }, { inlines: [text("b")], note: note({ title: "Two" }) }] },
      ]),
      undefined,
      undefined,
      3,
    );
    expect(html).toContain('data-tlr-opens="tlr-note-3-0-0"');
    expect(html).toContain('data-tlr-opens="tlr-note-3-0-1"');
    expect(html).toContain('data-tlr-id="tlr-note-3-0-1"');
  });

  it("a note with no words renders no trigger and no mount (PQ-5)", () => {
    const html = renderTable(
      table([{ cells: [{ inlines: [text("x")] }, { inlines: [text("y")], note: note({ content: [{ type: "p", inlines: [text("  ")] }] }) }] }]),
    );
    expect(html).not.toContain("data-tlr-opens");
    expect(html).not.toContain("tlr-ctable-notes");
  });

  it("a table without notes renders exactly as before", () => {
    const plain = table([{ cells: [{ inlines: [text("x")] }, { inlines: [text("y")] }] }]);
    expect(renderTable(plain)).toBe(
      '<div class="tlr-ctable-wrap"><table class="tlr-ctable" role="table"><caption>Options</caption>' +
        '<thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">Option</th>' +
        '<th scope="col" role="columnheader">Watch for</th></tr></thead><tbody role="rowgroup">' +
        '<tr role="row"><th scope="row" role="rowheader">x</th><td role="cell" data-label="Watch for">y</td></tr>' +
        "</tbody></table></div>",
    );
  });
});
