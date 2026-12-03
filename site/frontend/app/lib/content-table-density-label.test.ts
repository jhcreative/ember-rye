// BACKLOG-0376 — a compact content table and a cell label mark, rendered.
//
// Render-unit (a tree in, an HTML string out). Red first on v1.0.4: no density class, and a
// `label` run rendered as bare text. A table saved before 0376 (no `density`) renders
// byte-for-byte as it did.

import { describe, expect, it } from "vitest";

import { renderTable } from "./content-table-render";
import type { components } from "./api/types.gen";

type TableBlock = components["schemas"]["TableBlock"];

const text = (t: string, marks?: ("strong" | "em" | "label")[]) => ({
  type: "text" as const,
  text: t,
  ...(marks ? { marks } : {}),
});
const cite = (cid: string) => ({ type: "cite" as const, cite_id: cid });

const table = (over: Partial<TableBlock> = {}): TableBlock => ({
  type: "table",
  caption: "Options",
  columns: ["Option", "Evidence"],
  row_headers: true,
  density: "default",
  rows: [{ cells: [{ inlines: [text("Hormone therapy"), text("Ingest", ["label"])] }, { inlines: [text("Strong")] }] }],
  ...over,
});

describe("density", () => {
  it("compact marks the table; default and a pre-0376 table do not", () => {
    expect(renderTable(table({ density: "compact" }))).toContain('<table class="tlr-ctable tlr-ctable--compact" role="table">');
    expect(renderTable(table())).toContain('<table class="tlr-ctable" role="table">');
    const legacy = table();
    delete (legacy as Partial<TableBlock>).density;
    expect(renderTable(legacy)).toBe(renderTable(table()));
  });

  it("an unknown density value renders as default (the renderer fails closed)", () => {
    const odd = table({ density: "dense" as unknown as TableBlock["density"] });
    expect(renderTable(odd)).toContain('<table class="tlr-ctable" role="table">');
  });
});

describe("T-1: a table stored as 1.0.5 stored it", () => {
  it("absent density and absent notes render exactly as the explicit defaults", () => {
    // The backend no longer writes `density: "default"` or `note: null` (T-1, v1.0.6 DOD-3), so
    // a re-saved plain table reaches the renderer with neither key. The HTML must not move.
    const explicit = table({
      rows: [{ cells: [{ inlines: [text("Hormone therapy")], note: null }, { inlines: [text("Strong")], note: null }] }],
    });
    const stored = structuredClone(explicit) as Partial<TableBlock>;
    delete stored.density;
    for (const row of stored.rows ?? []) for (const cell of row.cells ?? []) delete cell.note;
    expect(JSON.stringify(stored)).not.toMatch(/density|note/);
    expect(renderTable(stored as TableBlock)).toBe(renderTable(explicit));
    expect(renderTable(stored as TableBlock)).not.toContain("data-tlr-opens");
  });
});

describe("the label mark", () => {
  it("renders a label run as a span in the cell, its words as text", () => {
    const html = renderTable(table());
    expect(html).toContain(
      '<th scope="row" role="rowheader">Hormone therapy<span class="tlr-cell-label">Ingest</span></th>',
    );
  });

  it("escapes a label's text", () => {
    const html = renderTable(
      table({ rows: [{ cells: [{ inlines: [text('<img src=x onerror="a()">', ["label"])] }, { inlines: [] }] }] }),
    );
    expect(html).toContain('<span class="tlr-cell-label">&lt;img src=x onerror=&quot;a()&quot;&gt;</span>');
    expect(html).not.toContain("<img");
  });

  it("wraps the other marks and a link, so a label is one unit on its own line", () => {
    const html = renderTable(
      table({
        rows: [
          {
            cells: [
              { inlines: [{ ...text("Topical", ["strong", "label"]), href: "/topicals" }] },
              { inlines: [] },
            ],
          },
        ],
      }),
    );
    expect(html).toContain(
      '<span class="tlr-cell-label"><a class="tlr-prose-link" href="/topicals"><strong>Topical</strong></a></span>',
    );
  });

  it("a cell without a label is unchanged, and a cite beside a label still numbers", () => {
    const html = renderTable(
      table({ rows: [{ cells: [{ inlines: [text("HRT"), text("Ingest", ["label"]), cite("r1")] }, { inlines: [text("x")] }] }] }),
      new Map([["r1", 4]]),
      new Set(),
    );
    expect(html).toContain('<span class="tlr-cell-label">Ingest</span><sup class="tlr-cite-ref" id="cite-ref-r1"><a href="#cite-r1">[4]</a></sup>');
    expect(html).toContain('<td role="cell" data-label="Evidence">x</td>');
  });
});
