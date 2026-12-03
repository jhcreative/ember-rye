// Citations block public renderer (BLOCKS-09). A numbered <ol> of external sources inside
// the collapsed-by-default Disclosure (content fully in the DOM — PQ-1). Numbers are the
// <ol> item positions — derived from list order, never stored, so a reorder renumbers with
// no edit. Each <li> carries id="cite-{cid}" as the anchor an inline reference back-links to
// (BLOCKS-10 forward-hook — harmless now).
//
// SECURITY (same posture as section-render): title/note are escaped DOM text; url goes
// through the shared safeHref allow-list (https/relative/fragment) and is escaped on emit —
// an unsafe url fails closed (the title renders as plain text, no live <a>). An off-site
// https link opens in a new tab with the tab-nabbing guard.

import { escapeHtml as esc } from "./html-escape";
import { safeHref } from "./section-render";
import { renderDisclosure } from "./disclosure-render";
import type { components } from "./api/types.gen";

type CitationsBlock = components["schemas"]["CitationsBlock"];

/**
 * Split a reference's title into its AUTHOR LIST and the rest (John, 2026-09-23: "reduce link to
 * just the author names, so just they are clickable and the rest is not blue … for better
 * readability"). Vancouver style ends the authors at the first ". " — "El Gendy SN, … El Sayed AM.",
 * "Link JHF.", "Mijaljica D, …, et al." — so that is the cut. A title with no ". " has no
 * recognisable author list ("Smith 2024", a bare web page title) and comes back whole, which keeps
 * today's whole-title link for it: we never guess where a name ends.
 */
export function splitCiteAuthors(title: string): { authors: string; rest: string } | null {
  const cut = title.indexOf(". ");
  return cut < 1 ? null : { authors: title.slice(0, cut), rest: title.slice(cut) };
}

/**
 * Render the Citations block. Empty-title citations are dropped (honest empty — a blank
 * just-added row never renders); "" is returned when nothing remains.
 *
 * BLOCKS-10: each source shows an explicit `[n]` (its number) and, when at least one inline
 * marker points here, a back-arrow `↩` linking up to the FIRST reference (`#cite-ref-{cid}`).
 * The number is DERIVED — `citeNumbers` (built once per page from the citations' order) is the
 * authority so a source's `[n]` and its inline markers agree even after empty-title sources are
 * dropped or the list is reordered. Without a map (the block rendered standalone) we fall back
 * to the item's 1-based position. The explicit `[n]` replaces the old native `<ol>` marker (the
 * list is now `list-style:none`) so a filtered/reordered list never drifts from the markers.
 */
export function renderCitations(
  block: CitationsBlock,
  citeNumbers?: Map<string, number>,
  /** The cids the page's body references (BACKLOG-0123). Absent → every source gets its
   *  back-arrow (a standalone render has no body to consult); present → only referenced ones. */
  referencedCids?: Set<string>,
): string {
  const items = (block.citations ?? []).filter((c) => (c.title ?? "").trim());
  if (items.length === 0) return "";
  const li = items
    .map((c, i) => {
      const n = citeNumbers?.get(c.cid) ?? i + 1;
      const safeCid = esc(c.cid);
      const num = `<span class="tlr-cite-num">[${n}]</span> `;
      const url = c.url ? safeHref(c.url) : null;
      // The link sits on the AUTHORS only when the title has an author list; the title, journal
      // and year follow as plain text. Both halves are escaped separately — the split happens on
      // the raw string, so an entity can never be cut in half.
      const parts = url ? splitCiteAuthors(c.title) : null;
      const linked = esc(parts ? parts.authors : c.title);
      const after = parts ? esc(parts.rest) : "";
      const cls = parts ? ' class="tlr-cite-authors"' : "";
      const titleNode = url
        ? url.startsWith("https://")
          ? `<a${cls} href="${esc(url)}" target="_blank" rel="noopener noreferrer">${linked}</a>${after}`
          : `<a${cls} href="${esc(url)}">${linked}</a>${after}`
        : esc(c.title);
      const note =
        c.note && c.note.trim() ? ` <span class="tlr-cite-note">${esc(c.note)}</span>` : "";
      // The back-arrow jumps to the first inline reference of this source (the stamped
      // `id="cite-ref-{cid}"`). A source nothing references gets NO arrow (BACKLOG-0123): a
      // link whose target does not exist is a lying affordance, not an inert one — the
      // instance truth-pass reads it as a dangling anchor, and so does a reader who clicks.
      const back =
        referencedCids && !referencedCids.has(c.cid)
          ? ""
          : ` <a class="tlr-cite-back" href="#cite-ref-${safeCid}" aria-label="Back to reference">↩</a>`;
      return `<li class="tlr-cite-item" id="cite-${safeCid}">${num}${titleNode}${note}${back}</li>`;
    })
    .join("");
  const body = `<ol class="tlr-cite-list">${li}</ol>`;
  const label = block.title && block.title.trim() ? block.title : "Sources";
  return renderDisclosure({ label, bodyHtml: body, className: "tlr-citations" });
}
