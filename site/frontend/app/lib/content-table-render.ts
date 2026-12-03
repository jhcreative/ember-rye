// Content table render (BACKLOG-0340). A TableBlock → a real, captioned HTML table.
//
// The semantics are the renderer's, never the author's: one `<caption>`, a `<th scope="col">`
// per column, and — with `row_headers` — each row's first cell as `<th scope="row">`. Every
// cell's runs go through `renderInlines`, the SAME escaped rich emission a paragraph gets
// (marks, safe links, and a cite atom numbered from the page's one citation map), so a table
// can cite and nothing here builds markup from author data.
//
// THE PHONE STACK (BACKLOG-0268, shared). Below 640px of the table's own width (a container
// query in styles/_content-blocks.scss) every row becomes a card: the row header leads, and
// every other cell prints its column's name above its value from `data-label`. CSS
// `display: block` drops a table's implicit roles, so the explicit `role`s here keep the table
// a table to a screen reader at every width — the same fix Table.tsx carries for the
// Workbench. The row header carries no `data-label`: it is the card's title, and the column
// header above it already names it for assistive tech.
//
// Honest-empty (PQ-5): a table with no caption or no columns renders nothing (the editor
// prunes it from the save; this is the render-side backstop). An empty CELL renders an empty
// `<td>` — dropping it would slide every later value under the wrong header.

import type { components } from "./api/types.gen";
import { escapeHtml as esc } from "./html-escape";
import { renderInlines, renderSectionContent } from "./section-render";

type TableBlock = components["schemas"]["TableBlock"];
type RichInline = components["schemas"]["Inline"] | components["schemas"]["CiteInline"];
type CellNote = components["schemas"]["CellNote"];
type SectionContentNode = NonNullable<components["schemas"]["SectionBlock"]["content"]>[number];

/** BACKLOG-0376 — the table's density class; anything but `compact` is the 0340 table. */
const densityClass = (density: unknown): string =>
  density === "compact" ? "tlr-ctable tlr-ctable--compact" : "tlr-ctable";

/** BACKLOG-0371 — the column count at which a content table takes the wide column. */
export const WIDE_TABLE_MIN_COLUMNS = 4;

// ── A cell's note (BACKLOG-0374) ─────────────────────────────────────────────────────────────
//
// Long words leave the cell for a side panel, natively: the cell gets a real
// `<button data-tlr-opens>` (Orly's L-1: never an `<a>` carrying data-tlr-opens), and the table is
// followed by the ALT-03 side-panel mount, both built here from escaped author data — the 0340
// posture, so the RSB hub's Code-block mounts and agency-tier script go.
//
// JS OFF: a mount is a plain <div> of words, so the note's words render under the table, under
// its title. The button can do nothing without script, so beside it sits a plain link to those
// words, and the stylesheet shows exactly one of the two by `@media (scripting)`. JS ON: the
// enhancer builds the <dialog> and sets <html data-tlr-mounted>, which hides the words under the
// table; a tap before that is queued (EARLY_OPENS_INLINE, BACKLOG-0248).
//
// A MOUNT'S HTML EXISTS TWICE (the hidden original, the panel's copy), so nothing inside it may
// carry an `id` or a `for`. Two consequences, both handled here:
//   - the mount's id is on its WRAPPER (`.tlr-ctable-note`), the JS-off link's target;
//   - a cite's first-reference anchor (`id="cite-ref-{cid}"`, the Citations list's ↩ target)
//     cannot live in the body, so the body renders its cites WITHOUT ids and the anchor for any
//     cid it references first is an empty span in the CELL, beside the trigger. The ↩ lands the
//     reader on the row whose button opens the words that cited it.
// Numbering follows render order like any cell: a note's cites count after its cell's own runs,
// before the next cell's.

/** The note's mount id: per table on the page (its ordinal) and per cell. Slug-safe by
 *  construction, never author data. */
export const cellNoteId = (table: number, row: number, col: number): string =>
  `tlr-note-${table}-${row}-${col}`;

/** Every cite_id a note's body references, in order. */
function noteCids(content: CellNote["content"]): string[] {
  const out: string[] = [];
  const runs = (inl: unknown) => {
    for (const r of Array.isArray(inl) ? inl : []) {
      const c = r as { type?: string; cite_id?: unknown };
      if (c.type === "cite" && typeof c.cite_id === "string") out.push(c.cite_id);
    }
  };
  for (const n of content ?? []) {
    if (n.type === "p") runs(n.inlines);
    else for (const item of n.items ?? []) runs(item.inlines);
  }
  return out;
}

interface RenderedNote {
  id: string;
  title: string;
  body: string;
}

/** A cell's note → its in-cell trigger (with any first-reference anchors) and its mount parts.
 *  Null when the note has no label, no title or no words: nothing to open (PQ-5). */
function renderCellNote(
  note: CellNote | null | undefined,
  id: string,
  citeNumbers: Map<string, number> | undefined,
  seenCiteRefs: Set<string> | undefined,
): { trigger: string; note: RenderedNote } | null {
  if (!note) return null;
  const label = (note.label ?? "").trim();
  const title = (note.title ?? "").trim();
  if (!label || !title) return null;
  const cids = noteCids(note.content);
  // Render the body with every cid it cites already "seen", so no `id` is stamped inside the mount.
  const body = renderSectionContent(
    (note.content ?? []) as SectionContentNode[],
    undefined,
    citeNumbers,
    new Set(cids),
  ).join("");
  if (!body.trim()) return null;
  // The first-reference anchors this note owes, in its body's order: only cids that resolve
  // (a dangling marker drops, so it anchors nothing) and that nothing above has anchored.
  const anchors: string[] = [];
  for (const cid of cids) {
    if (citeNumbers?.get(cid) === undefined) continue;
    if (seenCiteRefs?.has(cid)) continue;
    seenCiteRefs?.add(cid);
    if (!seenCiteRefs && anchors.includes(cid)) continue;
    anchors.push(cid);
  }
  const name = esc(`${label}: ${title}`);
  const trigger =
    anchors.map((cid) => `<span class="tlr-cite-anchor" id="cite-ref-${esc(cid)}"></span>`).join("") +
    `<button type="button" class="tlr-cell-note-trigger" data-tlr-opens="${esc(id)}" ` +
    `aria-haspopup="dialog" aria-label="${name}">${esc(label)}</button>` +
    `<a class="tlr-cell-note-link" href="#${esc(id)}" aria-label="${name}">${esc(label)}</a>`;
  return { trigger, note: { id, title, body } };
}

/** The mounts after the table: one wrapper per note (its id the JS-off link's target), the
 *  visible title for a reader without script, then the ALT-03 mount the enhancer turns into a
 *  <dialog>. `data-tlr-props` is JSON in a single-quoted attribute; escapeHtml covers `'` and
 *  `&`, the feed panel's proven pairing. `titleTransform: none` keeps the author's casing. */
function renderNotes(notes: RenderedNote[]): string {
  if (notes.length === 0) return "";
  return (
    `<div class="tlr-ctable-notes">` +
    notes
      .map((n) => {
        const props = esc(JSON.stringify({ title: n.title, titleTransform: "none" }));
        return (
          `<div class="tlr-ctable-note" id="${esc(n.id)}">` +
          `<p class="tlr-ctable-note-title">${esc(n.title)}</p>` +
          `<div data-tlr-primitive="side-panel" data-tlr-id="${esc(n.id)}" data-tlr-props='${props}'>` +
          `<div class="tlr-cell-note-body">${n.body}</div></div></div>`
        );
      })
      .join("") +
    `</div>`
  );
}

export function renderTable(
  block: TableBlock,
  citeNumbers?: Map<string, number>,
  seenCiteRefs?: Set<string>,
  /** BACKLOG-0374 — this table's ordinal among the page's tables, so each note's mount id is
   *  unique on the page. The page renderer counts; a standalone render is table 0. */
  tableIndex = 0,
): string {
  const caption = (block.caption ?? "").trim();
  const columns = block.columns ?? [];
  if (!caption || columns.length === 0) return "";
  const rowHeaders = Boolean(block.row_headers);

  const head = columns
    .map((label) => `<th scope="col" role="columnheader">${esc(label)}</th>`)
    .join("");
  const notes: RenderedNote[] = [];
  const body = (block.rows ?? [])
    .map((row, i) => {
      const cells = columns
        .map((label, j) => {
          const cell = row.cells?.[j];
          let inner = renderInlines(
            cell?.inlines as RichInline[] | undefined,
            citeNumbers,
            seenCiteRefs,
            true, // BACKLOG-0376: a cell's runs may carry the label mark
          );
          const note = renderCellNote(cell?.note, cellNoteId(tableIndex, i, j), citeNumbers, seenCiteRefs);
          if (note) {
            inner += note.trigger;
            notes.push(note.note);
          }
          return rowHeaders && j === 0
            ? `<th scope="row" role="rowheader">${inner}</th>`
            : `<td role="cell" data-label="${esc(label)}">${inner}</td>`;
        })
        .join("");
      return `<tr role="row">${cells}</tr>`;
    })
    .join("");

  // BACKLOG-0371 — four or more columns may use the page's WIDE column (RSB canon §8), by count,
  // not an author switch (Jony: one rule). But the table never widens the page itself (John,
  // 2026-10-05: "it should respect overall page content width - if overall page is narrow - table
  // stays narrow. when page has wide max, table is wide"): no `tlr-layout-wide` here, so a
  // text-only page keeps every block at 720 and only a page already opened wide lets it spread.
  const wrap =
    columns.length >= WIDE_TABLE_MIN_COLUMNS ? "tlr-ctable-wrap tlr-ctable-wrap--wide" : "tlr-ctable-wrap";
  return (
    `<div class="${wrap}"><table class="${densityClass(block.density)}" role="table">` +
    `<caption>${esc(caption)}</caption>` +
    `<thead role="rowgroup"><tr role="row">${head}</tr></thead>` +
    `<tbody role="rowgroup">${body}</tbody></table></div>` +
    renderNotes(notes)
  );
}
