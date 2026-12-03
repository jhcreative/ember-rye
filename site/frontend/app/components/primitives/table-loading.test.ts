// BACKLOG-0451 (PQ-33) — a Table whose rows are on their way draws its own shape: the toolbar,
// N skeleton rows in the columns' shapes, hidden from assistive tech, with one status line that
// says what is loading. And it never says "0 posts", "Nothing here yet" or "Page 1 of 0" about
// rows it hasn't seen (PQ-5). The 150ms no-flash delay and the ripple are CSS, pinned below
// from the stylesheet, because they are not markup.
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Table, type TableColumn } from "./Table";

interface Row {
  id: string;
  title: string;
}
const columns: TableColumn<Row>[] = [
  { key: "cover", header: "", skeleton: "thumb" },
  { key: "title", header: "Title" },
  { key: "date", header: "Published", skeleton: "short" },
  { key: "x", header: "", skeleton: "none" },
];
const render = (props: Record<string, unknown>) =>
  renderToStaticMarkup(
    createElement(Table<Row>, {
      columns,
      rows: [],
      rowKey: (r: Row) => r.id,
      countUnit: "post",
      searchable: true,
      ...props,
    }),
  );

describe("Table — loading (BACKLOG-0451)", () => {
  it("draws skeletonRows rows in the columns' own shapes, hidden from assistive tech", () => {
    const html = render({ loading: true });
    const rows = html.match(/<tr[^>]*aria-hidden="true"[^>]*>/g) ?? [];
    expect(rows).toHaveLength(6);
    expect(
      render({ loading: true, skeletonRows: 3 }).match(
        /<tr[^>]*aria-hidden="true"[^>]*>/g,
      ),
    ).toHaveLength(3);
    // Per row: one thumb, one line (the default), one short, none for "none".
    expect(html.match(/skeleton-thumb/g)).toHaveLength(6);
    expect(html.match(/skeleton-line/g)).toHaveLength(6);
    expect(html.match(/skeleton-short/g)).toHaveLength(6);
  });

  it("says what is loading, once, and nothing it hasn't seen", () => {
    const html = render({ loading: true });
    expect(html).toContain('aria-busy="true"');
    expect(html.match(/role="status"[^>]*>Loading posts…</g)).toHaveLength(1);
    expect(html).not.toContain("Nothing here yet.");
    expect(html).not.toContain("Pagination");
    // The count keeps its room but is not shown (it would say 0).
    expect(html).toMatch(/class="[^"]*countWaiting[^"]*"/);
  });

  it("is the ordinary table once the rows land", () => {
    const html = render({
      loading: false,
      rows: [{ id: "1", title: "A post" }],
    });
    expect(html).not.toContain("aria-busy");
    expect(html).not.toContain("skeleton");
    expect(html).not.toContain("Loading posts");
    expect(html).toContain("A post");
  });

  it("the stylesheet holds the 150ms no-flash delay, the ripple, and stops it for reduced motion", () => {
    const scss = readFileSync(
      new URL("./Table.module.scss", import.meta.url),
      "utf8",
    );
    expect(scss).toMatch(
      /\.skeletonRow \{\s*animation: tlr-skeleton-appear 0s linear 150ms both;/,
    );
    expect(scss).toMatch(/animation: tlr-skeleton-ripple/);
    expect(scss).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.skeleton \{\s*animation: none;/,
    );
  });
});
