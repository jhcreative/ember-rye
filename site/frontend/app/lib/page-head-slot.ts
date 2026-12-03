// The page HEAD slot (BACKLOG-0505): a module body that lays the page's head out beside its own
// parts draws it there, and core leaves its own out.
//
// An ordinary page, and every module item until now, gets its head (the section eyebrow, the h1,
// the subtitle) from page-view.tsx, at the top of the column, OUTSIDE the body. A composition
// that sets the title beside a picture (the blog's image-led post: the cover in the larger
// column, the title, byline and lead beside it) cannot reach a heading two wrappers above it
// without flattening core's wrappers (`display: contents`), which is how a site layer had to do
// it and why it broke whenever the template moved. So the module says WHERE the head goes, with
// one static marker in its body, and core puts it there:
//
//   - the marker is the signal. A body that carries it gets the head in place of the marker and
//     no head in the column; a body without it renders exactly as before. Core names no module.
//   - core still DRAWS the head, from the same props and with the same classes, so its words and
//     its one h1 are core's either way: the module never renders a title of its own.
//   - the decision is made once, on the server (`RenderedPage.headInBody`), and travels with the
//     page, because the client may read the body back out of the document (BACKLOG-0205) with
//     the marker already replaced.

import { escapeHtml } from "./html-escape";

/** The marker a module body carries where the page head belongs. Static, and never author data:
 *  core strips it from the authored body before a module sees it (`stripPageHeadSlot`), so only
 *  the module's own template can emit it (v1.1.6 cold review m-3). */
export const PAGE_HEAD_SLOT = "<!--tlr:page-head-->";

/** Author markup without the marker. A Code block (or a code-mode body) emits the author's HTML
 *  raw; a snippet that carries the marker would otherwise move the page's title into it. */
export function stripPageHeadSlot(html: string): string {
  return html.split(PAGE_HEAD_SLOT).join("");
}

/** Does this body ask for the page head? */
export function carriesPageHeadSlot(html: string | null | undefined): boolean {
  return (html ?? "").includes(PAGE_HEAD_SLOT);
}

export interface PageHead {
  sectionLabel: string | null;
  title: string | null;
  subtitle: string | null;
}

/**
 * The head as markup: the same three elements, classes and order page-view renders in the
 * column, inside a `<header class="tlr-page-head">` the composition can place as one item.
 * Every value is escaped; a missing one is simply absent (never an empty heading).
 */
export function pageHeadHtml({
  sectionLabel,
  title,
  subtitle,
}: PageHead): string {
  const eyebrow = sectionLabel
    ? `<p class="tlr-page-eyebrow">${escapeHtml(sectionLabel)}</p>`
    : "";
  const h1 = title
    ? `<h1 class="tlr-page-title-display">${escapeHtml(title)}</h1>`
    : "";
  const deck = subtitle
    ? `<h2 class="tlr-page-subtitle">${escapeHtml(subtitle)}</h2>`
    : "";
  return `<header class="tlr-page-head">${eyebrow}${h1}${deck}</header>`;
}

/** The body with the head in its slot. Only the first marker takes it, so a body can never
 *  carry two h1s; any further marker is dropped. A body without one comes back unchanged. */
export function placePageHead(html: string, head: PageHead): string {
  const at = html.indexOf(PAGE_HEAD_SLOT);
  if (at < 0) return html;
  const rest = html
    .slice(at + PAGE_HEAD_SLOT.length)
    .split(PAGE_HEAD_SLOT)
    .join("");
  return html.slice(0, at) + pageHeadHtml(head) + rest;
}
