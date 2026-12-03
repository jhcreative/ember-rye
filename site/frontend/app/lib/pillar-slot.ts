// Pillar child card grid + slot resolution — UPM-03 AC-UPM03.02 / ADR-0010 §2,
// upgraded to a CARD GRID by ALBUM-03.
//
// A pillar is a top-level page that HAS children. It renders its own authored
// html/js/scss as a wrapper PLUS a system-rendered grid of its children. This
// module decides WHERE that system grid lands inside the authored html and
// composes the final body html for the page wrapper:
//
//   - If the authored html contains the designated slot element
//     `<nav data-pillar-children>…</nav>`, the system grid replaces that
//     element's INNER content (the author's own <nav> attributes — class,
//     aria-label, etc. — are preserved, so author styling/aria still apply; any
//     placeholder markup the author put inside is discarded for the live grid).
//   - Otherwise the system grid is APPENDED after the authored content, wrapped
//     in a default `<nav aria-label="In this section">`. This append-fallback
//     guarantees the child grid is NEVER silently dropped (honest systems,
//     PQ-5) even if the author forgot the slot.
//
// DESIGN DECISION (Nathan, 2026-06-02 — confirmed in use):
//   Slot element = `<nav data-pillar-children>`. A <nav> is the correct landmark
//   for a list of navigational links (PQ-6 / WCAG). The data-* attribute is the
//   contract; the author may add class/aria-label/etc. and they survive.
//
// WHY compose an html string here (and not splice React across the slot):
//   The authored html is rendered via a single dangerouslySetInnerHTML block
//   (admin-trusted, ADR-0005). Splitting an element like <nav> across two
//   separate innerHTML blocks would let the browser's parser auto-close the open
//   tag at the block boundary — the nesting would break, and SSR/hydration would
//   diverge. So we build ONE html string: authored html with the system grid
//   spliced in at the slot. All system data interpolated here is HTML-escaped so
//   a title or media id containing markup characters cannot break out.
//
// ── ALBUM-03: what the card grid is ─────────────────────────────────────────
// The pillar's child grid IS the album index (the WP→Tailor album design: pillar
// page → child-page albums). Each child renders as ONE card: its cover photo in a
// 4:3 crop, its title beneath, the whole card a single link to the child page.
// Cards are the global default for pillar children — they replaced the plain link
// list (John's call).
//
// SECURITY — the cover render (Orly, AC-ALBUM03.03) — READ BEFORE EDITING:
//   The cover is emitted as an `<img src>` built through `mediaSrc`
//   (`encodeURIComponent` on the id) and then `esc`'d into the attribute. BOTH
//   guards, in that order — encodeURIComponent makes the id a safe URL path
//   segment; escapeHtml stops it closing the `src="…"` attribute.
//   NEVER put a media id into an inline-style `url("…")` custom property the way
//   `components/hero/ImageHero.tsx` does: CSS has its own escaping rules that
//   neither guard satisfies, which makes that pattern a stored-CSS-injection sink.
//   `card_media_id` is already UUID-constrained twice over (the ALBUM-01 write-edge
//   `MEDIA_ID_REGEX`, and ALBUM-02's `_valid_card_id` guarding every fallback rung),
//   so this is defense-in-depth — and it stays that way.
//   See auto-memory `reference_media_id_css_url_sink`.

import { escapeHtml } from "./html-escape";
import { CROP_WIDTHS, croppedSrc } from "./media-url";
import { pointerSvgMarkup } from "./pointer-svg";
import { sliderShell } from "./slider";
import { MQ_MOBILE } from "./breakpoints";
import { aspectAttr, boxOf, cropTokenOf, gridAspectOf, type GridAspect } from "./grid-aspect";

const SLOT_TAG = "data-pillar-children";

// The two 4:3 renditions the backend will actually produce (media-url.CROP_WIDTHS).
// 400 is the 1x card; 900 is the 2x/retina source the browser picks for the same slot.
// A width outside this pair silently returns an UNCROPPED image — see media-url.ts.
const [CARD_WIDTH_1X, CARD_WIDTH_2X] = CROP_WIDTHS;

// Shown under a child's title when the author has written no meta_description. A generic
// prompt beats an empty line: the cards sit in a grid, and one card missing its sentence
// while its neighbour has one reads as a rendering fault rather than an unwritten field.
const CARD_SUMMARY_FALLBACK = "Learn more…";
// The section's own heading. Framework-level English alongside the existing default
// `aria-label="In this section"` — an authored per-pillar heading is a later question.
const CARD_GRID_TITLE = "Learn more";
const CARD_GRID_TITLE_ID = "tlr-section-nav-heading";

// What slot the cover actually occupies, so the browser picks the right rendition.
//
// This MUST track `.tlr-page-card-media`'s width in app.scss or the browser over- or
// under-fetches. ONE row shape at every width now (John, 2026-08-15 — no more separate
// desktop-tile/mobile-row breakpoints, so this hint no longer needs a size PER regime):
//   • ≥641px — the row's image is a fixed 280px;
//   • ≤640px (the shared `tlr-mobile` breakpoint) — the row's image steps down to 120px.
// At 280px, DPR2 needs 560 real px, so the 900w rendition (CROP_WIDTHS' larger rung) is
// still the right, sharper pick — the pipeline tops out there; a box wider than that ships
// the sharpest image available, not a perfect match, same trade the old 190px slot made.
const CARD_SIZES = `${MQ_MOBILE} 120px, 280px`;

export interface ChildLink {
  slug: string;
  title: string;
  /**
   * The child's EFFECTIVE card cover (ALBUM-02 `card_media_id`): thumbnail → hero →
   * first gallery image → first image block → null. Null is a first-class value —
   * it renders a title-only card, never a broken image (AC-ALBUM03.05).
   */
  cardMediaId: string | null;
  cardFocalX: number | null;
  cardFocalY: number | null;
  /**
   * The child's authored one-sentence description (`meta_description`), shown under the
   * title. Null when unwritten — the card then carries the generic prompt instead, because
   * an empty line under one card and a sentence under its neighbour makes the grid look
   * broken rather than sparse.
   */
  summary: string | null;
  /**
   * Publication status. Carried ONLY so the ItemList structured data can describe
   * the published site even when an admin previews the pillar with drafts visible
   * (`pillar-jsonld.ts`). The visible grid renders whatever the backend returned —
   * on the public path the backend already excluded drafts (`include_drafts=False`).
   */
  status: string;
}

/**
 * One child card.
 *
 * CONSTANT FORM (Jony, ALBUM-03 review). Every card is the same object: a 4:3 block,
 * then a label. What varies is only what the block CARRIES —
 *   • a photograph, when the child resolved a cover; or
 *   • the album's name set large, as its own typographic cover.
 * The first cut rendered a coverless child as a title-only card. That was honest but
 * it read as a FAILED image: grid items stretch to their row, so the card became a
 * tall empty box with its title stranded at the top — the exact impression the
 * honesty was meant to avoid. A name-as-cover is complete rather than missing.
 *
 * ACCESSIBLE NAME (AC-ALBUM03.07): the whole card is a single `<a>` named by the
 * label. Whatever fills the block is decorative in the same way a book jacket is —
 * the photograph carries `alt=""`, the typographic cover carries `aria-hidden="true"`.
 * Either way a screen reader announces the album's name exactly ONCE per link; the
 * typographic cover would otherwise say it twice.
 */
// The `width`/`height` on the cover below are the intrinsic box in CSS pixels, 4:3 —
// derivable with no schema change because the rendition is a SERVER crop at
// `CARD_CROP_ASPECT` ("4x3"), and `.tlr-page-card-media` in app.scss declares the same
// 4:3 box. 400x300 is exactly 4:3 and 400 is `CARD_WIDTH_1X`, so the pair matches both
// the declared shape and the default request. Same treatment, same reasoning, as
// `feed-events.ts`'s `.tlr-event-image` and gallery-render's two producers (BACKLOG-0111).
//
// BACKLOG-0499: the pillar's `card_aspect` picks the crop, and the pair follows it (lib/grid-
// aspect.ts); the default 4:3 is exactly the CARD_CROP_ASPECT and 400x300 described above.
function renderCardHtml(parentSlug: string, child: ChildLink, aspect: GridAspect): string {
  const href = `/${encodeURIComponent(parentSlug)}/${encodeURIComponent(child.slug)}`;
  const id = child.cardMediaId;
  const token = cropTokenOf(aspect); // "4:3" is CARD_CROP_ASPECT itself
  const box = boxOf(aspect);
  const cover = id
    ? `<img class="tlr-page-card-img" src="${escapeHtml(
        croppedSrc(id, CARD_WIDTH_1X, child.cardFocalX, child.cardFocalY, token),
      )}" srcset="${escapeHtml(
        `${croppedSrc(id, CARD_WIDTH_1X, child.cardFocalX, child.cardFocalY, token)} ${CARD_WIDTH_1X}w, ` +
          `${croppedSrc(id, CARD_WIDTH_2X, child.cardFocalX, child.cardFocalY, token)} ${CARD_WIDTH_2X}w`,
      )}" sizes="${escapeHtml(CARD_SIZES)}" width="${box.w}" height="${box.h}" alt="" loading="lazy" decoding="async" />`
    : `<span class="tlr-page-card-cover-type" aria-hidden="true">${escapeHtml(child.title)}</span>`;
  // No `--no-cover` modifier class: under the constant form a coverless card needs no
  // different styling, so the class would style nothing (dead markup, DOD-4). The
  // honest signal that a card has no photograph is the presence of the typographic
  // cover element itself — that is what tests and any future styling select on.
  // The summary, and the forward Pointer that makes the card read as a way OUT of this
  // page rather than an illustration on it (ADR-0019 — the one signifier that rotates, so
  // "forward" here is the same mark as "next" everywhere else). Decorative: the card's
  // single <a> is already named by the title, and a screen reader must not hear a stray
  // "right pointing triangle" between them.
  //
  // MOVED INLINE, immediately after the title text (John, 2026-08-29, reverting the
  // 2026-07-27 "own column" decision below this comment used to describe). The prior
  // architecture put the Pointer in its own flex column specifically because a clamped
  // SUMMARY line would push it out of the row if it sat inline at the end of the
  // sentence — that risk is real again here, but against `.tlr-page-card-title`
  // (`-webkit-line-clamp: 2`) instead of the summary, since the arrow now lives inside
  // the title's own span. A title long enough to wrap to 2 lines WOULD risk clipping the
  // arrow the same way the original fix prevented for the summary — worth remembering if
  // a title ever grows. Verified against johnhiemstra-com-v4's live Services children
  // ("Your First AI Hire", "Timebox Collaboration", "Project Based"): none wrap to 2
  // lines at any checked width, so the clamp never engages there, but that is a property
  // of THOSE titles, not a guarantee this file makes.
  const summary = child.summary?.trim() || CARD_SUMMARY_FALLBACK;
  return (
    `<li class="tlr-page-card">` +
    `<a class="tlr-page-card-link" href="${escapeHtml(href)}">` +
    `<span class="tlr-page-card-media">${cover}</span>` +
    `<span class="tlr-page-card-body">` +
    `<span class="tlr-page-card-text">` +
    `<span class="tlr-page-card-title">${escapeHtml(child.title)}` +
    pointerSvgMarkup("right", "tlr-page-card-arrow") +
    `</span>` +
    `<span class="tlr-page-card-summary">${escapeHtml(summary)}</span>` +
    `</span>` +
    `</span>` +
    `</a></li>`
  );
}

/**
 * Build the child card grid. `parentSlug` is the pillar's own slug; each child links
 * to `/{parentSlug}/{childSlug}` (one-level hierarchy, AC-UPM03.02). Children arrive
 * already in sort_order from the backend (UPM-01) — preserved, no client re-sort.
 *
 * Emitted as a `<ul>` so the grid is a LIST in the accessibility tree: assistive
 * tech announces "list, 12 items" and the user can jump item to item. CSS grid does
 * not change that — `display: grid` on a <ul> keeps the list semantics.
 */
function renderChildCardsHtml(
  parentSlug: string,
  children: ChildLink[],
  aspect: GridAspect,
): string {
  const items = children.map((c) => renderCardHtml(parentSlug, c, aspect)).join("");
  // A visible heading, not just a landmark label. The grid is a section of the page and
  // has to announce itself on the page as well as in the accessibility tree (John,
  // 2026-07-27) — a reader scanning past the pillar's prose should be told these are ways
  // onward, not shown four pictures and left to infer it. `id` so the wrapping <nav> can
  // point `aria-labelledby` at the visible words instead of carrying a second, invisible
  // name that can drift away from them.
  return (
    `<h2 class="tlr-page-card-grid-title" id="${CARD_GRID_TITLE_ID}">${escapeHtml(
      CARD_GRID_TITLE,
    )}</h2>` +
    // Wrapped in the SHARED slider shell (lib/slider.ts) — the same primitive every feed and
    // the reviews scroller already use, so the card rail gets one scroller and one set of
    // edge arrows rather than a fourth implementation. Above the desktop breakpoint the ul
    // is a horizontal rail (app.scss); below it the shell is inert and the ul is a vertical
    // stack of rows, so `slider-enhance` finds nothing to scroll and keeps both arrows
    // hidden — which is exactly its "nothing scrolls → neither arrow" rule.
    //
    // The arrows are SERVER-RENDERED and born `is-hidden` on purpose: this markup lands in a
    // React `dangerouslySetInnerHTML` container, and nodes injected there by an enhancer are
    // wiped when React re-syncs it. That is the D-15 defect; the shell exists because of it.
    sliderShell(
      `tlr-page-card-grid-track`,
      `<ul class="tlr-page-card-grid"${aspectAttr(aspect)}>${items}</ul>`,
      "Scroll to previous pages",
      "Scroll to more pages",
    )
  );
}

// Matches a single `<nav … data-pillar-children …>…</nav>` element, capturing
// its opening tag (group 1) so author attributes survive. The attribute may sit
// anywhere in the opening tag. We do not support a nested <nav> inside the slot
// (a slot is a leaf by contract); the lazy body match takes the first </nav>.
const SLOT_RE = new RegExp(
  `(<nav\\b[^>]*\\b${SLOT_TAG}\\b[^>]*>)[\\s\\S]*?</nav>`,
  "i",
);

/**
 * Compose the final pillar body html: the authored html with the system child
 * card grid spliced into the `<nav data-pillar-children>` slot, or appended after
 * the authored content when no slot is present.
 */
export function composePillarHtml(
  html: string,
  parentSlug: string,
  children: ChildLink[],
  cardAspect?: string | null,
): string {
  const list = renderChildCardsHtml(parentSlug, children, gridAspectOf(cardAspect));
  const m = SLOT_RE.exec(html);
  if (m) {
    const openTag = m[1];
    return html.slice(0, m.index) + openTag + list + "</nav>" + html.slice(m.index + m[0].length);
  }
  // Append-fallback: default landmark nav after the authored content.
  // Labelled BY the visible heading rather than by a separate aria-label: one set of words
  // for everyone, and no invisible name that can drift away from the one on screen.
  return `${html}<nav class="tlr-pillar-children" aria-labelledby="${CARD_GRID_TITLE_ID}">${list}</nav>`;
}
