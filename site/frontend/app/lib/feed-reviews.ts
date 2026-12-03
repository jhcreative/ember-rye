// FEEDS-03c — the public render of a `static` reviews feed: a horizontal gallery of review
// cards + one schema.org `Review` per review. This is the bespoke render for the `reviews`
// display format (the author does NOT template it — the system renders the card), the way
// galleries render their own semantic markup.
//
// SAFETY (escape-by-kind, §6): a review's VALUES are untrusted author/import data with NO
// raw HTML path — every value is `escapeHtml`'d, and the two URLs go through the shared
// `safeHref` allow-list (https / '/…' / '#…' only; unsafe → omitted). So review text
// containing markup renders inert, and a hostile URL never reaches a live href/src.
//
// No AggregateRating: a static feed carries no declared aggregate (too brittle); the real
// rating comes from the keyed API source later (John, 2026-07-11).

import { escapeHtml } from "./html-escape";
import { isOffSite, safeHref } from "./section-render";
import { sliderShell } from "./slider";
import {
  REVIEW_FORM_ACTION,
  REVIEW_NAME_MAX,
  REVIEW_SENT_MESSAGE,
  REVIEW_TEXT_MAX,
  REVIEW_TEXT_MIN,
} from "./review-form-contract";

type Record_ = Record<string, unknown>;

function str(rec: Record_, key: string): string {
  const v = rec[key];
  return v == null ? "" : String(v);
}

function ratingOf(rec: Record_): number {
  const n = Math.round(Number(rec.rating));
  return Number.isFinite(n) ? Math.max(0, Math.min(5, n)) : 0;
}

// One or two initials from the author name — the avatar fallback when there's no image_url.
function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const chars = parts
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? "")
    .join("");
  return chars || "★";
}

// Five stars: gold ★ up to the rating, grey outline ☆ after. Matches the StarRating primitive.
// Exported: the product feed card and the shop index render the SAME stars for a sellable's
// rating (John, 2026-09-14) — one glyph, one colour, one size, everywhere a rating shows.
export function renderStars(rating: number, label: number = rating): string {
  // `rating` decides the FILL and must be an integer — the test is `i <= rating`, so a
  // fractional value floors (4.8 → four gold stars). `label` is what assistive tech reads and
  // may keep its decimal. Callers with an average round for the fill and pass the average as
  // the label, so the picture and the sentence agree (Cesar's DOD-3 on v0.9.76).
  let out = `<span class="tlr-review-stars" role="img" aria-label="${label} out of 5 stars">`;
  for (let i = 1; i <= 5; i++) {
    out +=
      i <= rating
        ? `<span class="tlr-star-on" aria-hidden="true">★</span>`
        : `<span class="tlr-star-off" aria-hidden="true">☆</span>`;
  }
  return `${out}</span>`;
}

// image_url → the author image (safe-href, https only); absent/unsafe → an initials circle.
function renderAvatar(imageUrl: string, name: string): string {
  const safe = safeHref(imageUrl);
  if (safe) {
    return `<img class="tlr-review-avatar" src="${escapeHtml(safe)}" alt="" loading="lazy">`;
  }
  return `<span class="tlr-review-avatar tlr-review-initials" aria-hidden="true">${escapeHtml(
    initials(name),
  )}</span>`;
}

// Character threshold past which the 6-line clamp (app.scss `.tlr-review-text`) is LIKELY
// to actually cut the text off (John, 2026-08-15). This is an estimate, not a measurement —
// the real answer depends on the card's rendered width, the reader's root font size, and
// where the words happen to wrap, none of which are knowable at render time — so it is
// deliberately calibrated to the SAFE side: a review just under six real lines gets a "more"
// link it did not strictly need (harmless — the panel just shows the same text again) rather
// than one just over six lines silently losing its ending with no way to read the rest.
export const TRUNCATE_CHARS = 280;

/** The excerpt the WORKBENCH shows for a review (BACKLOG-0187) — cut at the same
 *  TRUNCATE_CHARS the public card keys its "more" on, so the two surfaces agree about which
 *  reviews are long, ending on a word boundary so no word is torn. Pure: the Reviews tab's
 *  cell renderer and its unit test call this; the public card keeps its whole text under the
 *  CSS clamp and is not changed by it. */
export function reviewExcerpt(text: string): { text: string; truncated: boolean } {
  if (text.length <= TRUNCATE_CHARS) return { text, truncated: false };
  const head = text.slice(0, TRUNCATE_CHARS);
  const cut = head.lastIndexOf(" ");
  return { text: (cut > 0 ? head.slice(0, cut) : head).trimEnd() + "…", truncated: true };
}

/**
 * The full review, shown in the side panel a truncated card's "more" link opens — the
 * avatar/stars sit as the FIRST child so `position: sticky` (app.scss) pins them to the top
 * of the panel's own scroll container while the untruncated text scrolls underneath, the
 * same "fixed head, scrolling body" shape a long provider bio already uses.
 */
function renderReviewPanelBody(
  rec: Record_,
  author: string,
  text: string,
): string {
  return (
    `<div class="tlr-review-panel-head">` +
    renderAvatar(str(rec, "image_url"), author) +
    renderStars(ratingOf(rec)) +
    `</div>` +
    `<blockquote class="tlr-review-panel-text">${escapeHtml(text)}</blockquote>`
  );
}

/** One review card — stars, the quote, and the author (image-or-initials) + optional Source.
 *  `id` must be unique across the PAGE (not just this card list) — it is what a truncated
 *  card's "more" trigger and its side-panel mount agree on (ALT-03's data-tlr-id contract). */
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The card's date line — "Sep 18, 2026" from an ISO instant, read as wall-clock components so
 *  no local zone can move it a day and SSR needs no locale (the events feed's rule). The
 *  machine-readable value stays in `<time datetime>`. "" for anything that is not a date, so a
 *  review with no usable `published_at` shows no date rather than "Invalid Date" (PQ-5). */
export function formatReviewDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso.trim());
  if (!m) return "";
  const month = MONTHS[+m[2] - 1];
  return month ? `${month} ${+m[3]}, ${m[1]}` : "";
}

export function renderReviewCard(rec: Record_, id: string): string {
  const author = str(rec, "author_name");
  const text = str(rec, "text");
  const safeSource = safeHref(str(rec, "source_url"));
  // source_url present → a "Source" click-out link (label always "Source"); absent → nothing.
  // The same treatment the events card's Tickets link gets, because it is the same thing:
  // a feed card's click-out to somebody else's site (John, 2026-08-13 — "offsite clicks
  // like these"). Fixed by the pair rule rather than left for next time: one control in two
  // voices, a card apart, is exactly what PP-10's enumerate clause exists to stop.
  //
  // `nofollow` STAYS and is not redundant with the rest. It is an SEO decision about a
  // review source — we quote them, we do not vouch for them — where `noopener noreferrer`
  // is a safety decision about the new tab. Different jobs, both wanted.
  const sourceOffsite =
    safeSource && isOffSite(safeSource)
      ? ` target="_blank" rel="noopener noreferrer nofollow"`
      : ` rel="nofollow"`;
  // The date the review was written — imported ones carry the source's date, on-site ones the
  // approval instant (John, 2026-09-18: "save and display datestamps for reviews"). A <time>
  // so the visible "Sep 18, 2026" and the machine value are one element.
  const publishedIso = str(rec, "published_at").trim();
  const publishedText = formatReviewDate(publishedIso);
  const dateNode = publishedText
    ? `<time class="tlr-review-date" datetime="${escapeHtml(publishedIso)}">${publishedText}</time>`
    : "";
  const sourceNode = safeSource
    ? `<a class="tlr-review-source" href="${escapeHtml(safeSource)}"${sourceOffsite}>Source</a>`
    : "";
  // The mount + trigger (ALT-03's own contract, reused as-is — see primitive-mount.ts) only
  // render for a review actually long enough to need them; a short review gets no hidden
  // markup at all, matching "no dead weight for the common case" everywhere else in this file.
  const truncated = text.length > TRUNCATE_CHARS;
  const moreNode = truncated
    ? `<button type="button" class="tlr-review-more" data-tlr-opens="${escapeHtml(id)}">more</button>`
    : "";
  const panelMount = truncated
    ? `<div data-tlr-primitive="side-panel" data-tlr-id="${escapeHtml(id)}" ` +
      `data-tlr-props="${escapeHtml(JSON.stringify({ title: author || "Review" }))}">` +
      renderReviewPanelBody(rec, author, text) +
      `</div>`
    : "";
  return (
    `<figure class="tlr-review-card">` +
    // Header row: the avatar (upper-left) with the stars inline after it.
    `<header class="tlr-review-head">` +
    renderAvatar(str(rec, "image_url"), author) +
    renderStars(ratingOf(rec)) +
    `</header>` +
    `<blockquote class="tlr-review-text">${escapeHtml(text)}</blockquote>` +
    moreNode +
    `<figcaption class="tlr-review-foot">` +
    `<span class="tlr-review-author">${escapeHtml(author)}</span>` +
    dateNode +
    sourceNode +
    `</figcaption>` +
    `</figure>` +
    panelMount
  );
}

/**
 * The reviews gallery — an optional title heading (the feed's own `title`, so it travels
 * with the feed, not a hand-authored section) + N review cards in a horizontal scroller.
 */
/**
 * The cards alone — no rail, no heading, no section (BACKLOG-0084). See
 * `renderEventCards` for why this is split rather than duplicated.
 *
 * `idPrefix` (default "review") only matters when a page could carry more than one reviews
 * feed — pass the feed's own `name` at call sites that have it, so two feeds on one page
 * cannot mint the same `data-tlr-id` for two different reviews (ALT-03's mount system
 * refuses a duplicate id and shows the SECOND one's card content inline rather than behind a
 * panel — see side-panel-enhance.ts — silently wrong is worse than that fallback, but
 * the fallback is itself worth avoiding).
 */
export function renderReviewCards(
  items: Record_[],
  count?: number | null,
  idPrefix = "review",
): string {
  const limit = count ?? items.length;
  const shown = items.slice(0, Math.max(0, limit));
  return shown.length
    ? shown.map((rec, i) => renderReviewCard(rec, `${idPrefix}-${i}`)).join("")
    : `<div class="tlr-feed-empty">No reviews yet.</div>`;
}

/** The one anchor a page's rating link jumps to (ECOM-PDP-01): the page renderer gives it to
 *  the FIRST reviews feed it places, so two placed feeds never share an id. */
export const REVIEWS_ANCHOR_ID = "reviews";

/** The id of the review form's side-panel mount, and what "Add your review" opens
 *  (ECOM-REV-01). One per page — the page has ONE reviews anchor, so it has one form. */
export const REVIEW_FORM_ID = "review-form";

export function renderReviewsBlock(
  name: string,
  items: Record_[],
  count?: number | null,
  title?: string | null,
  /** ECOM-PDP-01 — `id` for the section, so the product page's "18 reviews" can link to it
   *  wherever the author placed the feed. Omitted → no id (a second reviews feed, a feed in
   *  a panel). The page renderer decides; this function never invents one. */
  anchorId?: string | null,
  /** ECOM-REV-01 — the section header carries **Add your review** (John: "blue text link"
   *  = the site's link colour), opening the form mount `REVIEW_FORM_ID`. The page renderer
   *  passes it for the anchored feed on a page an installed module calls a review target;
   *  this function never decides that a page is reviewable. */
  addReview = false,
): string {
  const body = renderReviewCards(items, count, name);
  // The feed's optional headline — the SAME `.tlr-gallery-title` an image gallery uses,
  // so a titled feed and a titled gallery read identically (John, 2026-07-12).
  const headline =
    title && title.trim()
      ? `<h2 class="tlr-gallery-title">${escapeHtml(title)}</h2>`
      : "";
  // With the link, the headline and the link share one header row (title left, link right
  // on wide screens; stacked on a phone — app.scss `.tlr-reviews-head`). Without it the
  // markup is byte-for-byte what it was, so a non-product page's feed is unchanged.
  const heading = addReview
    ? `<div class="tlr-reviews-head">${headline}` +
      `<a class="tlr-reviews-add" href="#${REVIEW_FORM_ID}" data-tlr-opens="${REVIEW_FORM_ID}">` +
      `Add your review</a></div>`
    : headline;
  const id = anchorId ? ` id="${escapeHtml(anchorId)}"` : "";
  return (
    `<section class="tlr-reviews"${id} data-feed="${escapeHtml(name)}">` +
    heading +
    sliderShell(
      "tlr-reviews-scroll",
      body,
      "Scroll to previous reviews",
      "Scroll to more reviews",
    ) +
    `</section>`
  );
}

/**
 * The "Add your review" form inside the ALT-03 side-panel mount (ECOM-REV-01, John's points
 * 3–4): name, five stars, a 600-character review, submit. Authored-shaped HTML — core mounts
 * the real `SidePanel` around it on the client (`side-panel-enhance`), and with JS off
 * the div survives inline where the renderer placed it (right after the reviews section) as a
 * plain `<form method="post">` the backend answers with a 303 back here.
 *
 * The stars are five radio inputs — a real form control, keyboard-operable (arrow keys move
 * the selection, as radios do), each labelled "n star(s)" for assistive tech and painted as
 * the primitive's ★ glyph for everyone else (`.tlr-review-form-stars`, app.scss). `required`
 * on the group means the browser refuses a submit with no star, same as the server (422).
 *
 * `website` is the honeypot: visually hidden AND `tabindex=-1` AND `autocomplete=off`, so no
 * human reaches it; a form-filler fills it and the server answers as if it worked.
 *
 * `sent` renders the thank-you in the form's place — the JS-off round trip landed back on
 * the page with `?review=sent#review-form`, and the anchor scrolls to exactly this.
 */
export function renderReviewForm(
  pageId: string,
  feedName: string,
  sent = false,
): string {
  const props = escapeHtml(JSON.stringify({ title: "Add your review" }));
  const open = `<div data-tlr-primitive="side-panel" data-tlr-id="${REVIEW_FORM_ID}" data-tlr-props='${props}'>`;
  if (sent) {
    return `${open}<p class="tlr-review-form-sent" role="status">${escapeHtml(REVIEW_SENT_MESSAGE)}</p></div>`;
  }
  // IMPLICIT labels everywhere (the control INSIDE its <label>), never `for`/`id`: the mount
  // enhancer copies this markup into the side panel and hides the original, so for the life
  // of the page there are TWO copies of the form in the DOM. A `for` would resolve to the
  // hidden original's id and a star clicked in the panel would check a radio nobody can see.
  const stars = [1, 2, 3, 4, 5]
    .map(
      (n) =>
        `<label class="tlr-review-form-star">` +
        `<input class="tlr-review-form-star-input" type="radio" name="rating" value="${n}" required>` +
        `<span aria-hidden="true">★</span>` +
        `<span class="tlr-review-form-sr">${n} star${n === 1 ? "" : "s"}</span></label>`,
    )
    .join("");
  return (
    open +
    `<form class="tlr-review-form" method="post" action="${REVIEW_FORM_ACTION}" data-tlr-review-form>` +
    `<input type="hidden" name="page_id" value="${escapeHtml(pageId)}">` +
    `<input type="hidden" name="feed_name" value="${escapeHtml(feedName)}">` +
    `<label class="tlr-review-form-field"><span class="tlr-review-form-label">Your name</span>` +
    `<input class="tlr-review-form-input" type="text" name="author_name" ` +
    `required maxlength="${REVIEW_NAME_MAX}" autocomplete="name"></label>` +
    `<fieldset class="tlr-review-form-stars"><legend class="tlr-review-form-label">Your rating</legend>` +
    `<div class="tlr-review-form-star-row">${stars}</div></fieldset>` +
    `<label class="tlr-review-form-field"><span class="tlr-review-form-label">Your review</span>` +
    `<textarea class="tlr-review-form-input tlr-review-form-text" name="text" ` +
    `required minlength="${REVIEW_TEXT_MIN}" maxlength="${REVIEW_TEXT_MAX}" rows="5"></textarea></label>` +
    // The live count: "0 / 600" at rest, the enhancer keeps it current. It is a real number
    // with JS off too — just not a moving one.
    `<p class="tlr-review-form-count" aria-live="polite"><span data-tlr-review-count>0</span> / ${REVIEW_TEXT_MAX}</p>` +
    `<label class="tlr-review-form-hp" aria-hidden="true">Website ` +
    `<input type="text" name="website" tabindex="-1" autocomplete="off"></label>` +
    `<button class="tlr-review-form-submit" type="submit">Send review</button>` +
    `<p class="tlr-review-form-status" role="status" aria-live="polite"></p>` +
    `</form></div>`
  );
}

/**
 * The `Review` node as a plain object, WITHOUT `@context` — the shape a module NESTS under its
 * `Product.review[]` on a review target (ECOM-REV-01 §6). That is the ONLY way a review reaches
 * structured data: BACKLOG-0217 removed the standalone per-review node, because a review
 * record names no product and a Review with no `itemReviewed` is invalid (and self-serving
 * to Google). Null for an unusable review (no author, no text, no rating).
 */
export function reviewNode(rec: Record_): Record<string, unknown> | null {
  const author = str(rec, "author_name").trim();
  const text = str(rec, "text").trim();
  const rating = ratingOf(rec);
  if (!author || !text || rating < 1) return null;
  const doc: Record<string, unknown> = {
    "@type": "Review",
    author: { "@type": "Person", name: author },
    reviewRating: {
      "@type": "Rating",
      ratingValue: rating,
      bestRating: 5,
      worstRating: 1,
    },
    reviewBody: text,
  };
  const published = str(rec, "published_at").trim();
  if (published) doc.datePublished = published;
  return doc;
}

/** The compact rating a product card carries beside its price: the primitive's stars (rounded
 *  average) and "18 reviews" — no numeric average (John, 2026-09-14: the stars say it). Empty
 *  when there is no count — no stars, never "0 reviews" (PQ-5). */
export function renderRatingLine(
  average: number | null,
  count: number | null,
): string {
  if (!count || count <= 0 || average == null || Number.isNaN(average))
    return "";
  const avg = Math.round(average * 10) / 10;
  return (
    `<span class="tlr-feed-product-rating">${renderStars(Math.round(avg), avg)}` +
    `<span class="tlr-feed-product-rating-count">${count} ${count === 1 ? "review" : "reviews"}</span></span>`
  );
}
