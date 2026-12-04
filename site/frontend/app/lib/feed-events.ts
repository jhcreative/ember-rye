// FEEDS-05 — the public render of a `static` events feed: event cards + one schema.org
// `Event` per record, as an ItemList. The bespoke render for the `events` display format
// (the author does NOT template it — the system renders the card), the way `reviews` does.
//
// SAFETY (escape-by-kind, §6): an event's VALUES are untrusted author/import data with NO
// raw HTML path — every value is `escapeHtml`'d and the URLs go through the shared
// `safeHref` allow-list (https / '/…' / '#…' only; unsafe → omitted). Event copy carrying
// markup renders inert, and a hostile URL never reaches a live href/src.
//
// DATES ARE READ LEXICALLY, NOT PARSED INTO A Date. An event's start is stored as ISO with
// its own offset ("2026-08-22T12:00:00-0400") and that string ALREADY IS the wall time at
// the venue. Constructing a Date and formatting it would re-express that instant in the
// server's or the browser's zone — so a 12pm retreat in Florida renders as 5pm to a server
// running UTC. Reading the characters is not a shortcut here; it is the only way to be
// right without shipping a timezone database. (BACKLOG-0048's lesson at the render layer.)
//
// WHAT WE DELIBERATELY DO NOT EMIT: `price`, because the source publishes none and a
// fabricated number is exactly the flattering fiction PQ-5 forbids; and `eventStatus`,
// because we cannot observe a cancellation — asserting EventScheduled for an event that
// was called off is worse than saying nothing.

import { escapeHtml } from "./html-escape";
import { ownMediaIdFromUrl, responsiveSrc } from "./media-url";
import { isOffSite, safeHref } from "./section-render";
import { serializeJsonLd } from "./jsonld/serialize";
import { sliderShell } from "./slider";

type Record_ = Record<string, unknown>;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function str(rec: Record_, key: string): string {
  const v = rec[key];
  return v == null ? "" : String(v);
}

interface Parts {
  y: number;
  mo: number;
  d: number;
  h: number;
  mi: number;
}

/** Read the wall-clock components out of an ISO string. Null if it isn't one. */
function parts(iso: string): Parts | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso.trim());
  if (!m) return null;
  return { y: +m[1], mo: +m[2], d: +m[3], h: +m[4], mi: +m[5] };
}

/** Weekday for a Y-M-D. Uses UTC so no local-zone shift can move it a day. */
function weekday(p: Parts): string {
  return DAYS[new Date(Date.UTC(p.y, p.mo - 1, p.d)).getUTCDay()] ?? "";
}

function clockOf(p: Parts): string {
  const suffix = p.h >= 12 ? "PM" : "AM";
  const h12 = p.h % 12 === 0 ? 12 : p.h % 12;
  return p.mi === 0 ? `${h12} ${suffix}` : `${h12}:${String(p.mi).padStart(2, "0")} ${suffix}`;
}

/**
 * Human date line. Same-day events show the start time; multi-day events show the span
 * and omit times, because "Sep 4, 12 PM – Sep 6, 2 PM" reads as a booking, not a retreat.
 */
export function formatEventDate(startIso: string, endIso: string): string {
  const s = parts(startIso);
  if (!s) return "";
  const e = parts(endIso);
  const sameDay = e != null && e.y === s.y && e.mo === s.mo && e.d === s.d;
  if (e && !sameDay) {
    const sameMonth = e.y === s.y && e.mo === s.mo;
    const left = `${weekday(s)}, ${MONTHS[s.mo - 1]} ${s.d}`;
    const right = sameMonth
      ? `${weekday(e)}, ${MONTHS[e.mo - 1]} ${e.d}`
      : `${weekday(e)}, ${MONTHS[e.mo - 1]} ${e.d}`;
    return `${left} to ${right}, ${e.y}`;
  }
  return `${weekday(s)}, ${MONTHS[s.mo - 1]} ${s.d}, ${s.y} · ${clockOf(s)}`;
}

/** The venue line: name, then address when it adds something the name doesn't. */
function placeLine(rec: Record_): string {
  if (rec.is_virtual === true) return "Online";
  const venue = str(rec, "venue").trim();
  const address = str(rec, "address").trim();
  if (venue && address) return `${venue} · ${address}`;
  return venue || address;
}

// THE CARD'S ARTWORK (BACKLOG-0082).
//
// Measured on a Bloom rail: 1707x1280 intrinsic delivered into a 414x311 box at 1.0 MB of PNG
// — roughly 17x the pixels the box uses. And the cost is not only bytes: a 1707px bitmap
// resampled to 414 in one step by the browser's own filter goes crunchy exactly where a
// generated rendition does not, so asking for the right width makes the card LOOK better as
// well as weigh less.
//
// OURS vs THEIRS, decided by URL shape. An events feed is a STATIC feed — its records are
// author-supplied, and `image` may legitimately be a third party's listing artwork with no
// rendition to ask for. That is ADR-0083's distinction, arrived at from the other side: there,
// the module had to say which images it owned; here, the URL already says.
//
// NO `ar=` PARAMETER, and this is the trap the ticket exists to keep closed. `app.scss` says
// "4:3 — the ratio the artwork pipeline crops to". It is not: `CROP_ASPECTS` is {4x5, 3x2},
// there is no 4x3, and a crop request outside that allowlist SILENTLY SERVES AN UNCROPPED
// ORIGINAL — this defect wearing a query string. The CSS already does the 4:3 with
// `object-fit: cover`; the plain `?w=` path is what it should be cropping.
function eventImageTag(image: string): string {
  const mediaId = ownMediaIdFromUrl(image);
  if (!mediaId) {
    // Not ours. Render it exactly as before — an external host has no rendition and its bytes
    // are not ours to size.
    return `<img class="tlr-event-image" src="${escapeHtml(image)}" alt="" loading="lazy" decoding="async">`;
  }
  // EXACT SIZES, NOT CANDIDATES (John, 2026-08-13: "feed card will always be same pixel
  // size in page so images can always be exact pixel size required there"). The rail column
  // is a fixed 440px, so the width `sizes` used to estimate is now simply known — and a
  // `sizes` hint is what goes wrong when the CSS already knows (pillar-slot.ts:77-95).
  //
  // A DPR srcset, therefore, not a width one: `1x, 2x` names the only two sizes this box can
  // ever need and lets the display pick. No `w` descriptors and no `sizes`, because there is
  // nothing left to estimate.
  //
  // THE 2× ENTRY IS THE FIX FOR "compressed", not a nicety. A 440px file in a 440px CSS box
  // is 440 device pixels stretched across 880 on a 2× screen, which reads as exactly the
  // soft, over-compressed artwork that started this. The previous 400px source was worse
  // again: upscaled even at 1×.
  //
  // Both widths are in `ALLOWED_VARIANT_WIDTHS`, which is load-bearing rather than
  // bookkeeping: an unlisted width does not fail, it serves the ORIGINAL (BACKLOG-0070/0082,
  // and the 1.78 MB hero on curationapp).
  const src = responsiveSrc(mediaId, 440);
  const srcset = `${responsiveSrc(mediaId, 440)} 1x, ${responsiveSrc(mediaId, 880)} 2x`;
  // The intrinsic box in CSS pixels, 4:3 — matching `aspect-ratio` in app.scss, which needs
  // its `height: auto` to stay the shape-decider. Without these attributes the browser
  // cannot reserve the box and a rail of cards reflows as each image lands.
  return (
    `<img class="tlr-event-image" src="${escapeHtml(src)}" srcset="${escapeHtml(srcset)}" ` +
    `width="440" height="330" alt="" loading="lazy" decoding="async">`
  );
}

/** One event card — artwork, date, title, place, blurb, and the ticket action. */
export function renderEventCard(rec: Record_): string {
  const title = str(rec, "title").trim();
  const when = formatEventDate(str(rec, "start_date"), str(rec, "end_date"));
  const place = placeLine(rec);
  const blurb = str(rec, "description_text").trim();
  const image = safeHref(str(rec, "image"));
  // tickets_url is the deeper link; event_url is the fallback destination.
  const action = safeHref(str(rec, "tickets_url")) || safeHref(str(rec, "event_url"));

  // The artwork is decorative here — the title beside it carries the meaning, so an empty
  // alt is correct and a repeated title would just make a screen reader say it twice.
  const media = image ? eventImageTag(image) : "";
  // A ticketing link is somebody else's site, so it opens in a new tab and takes the fixed
  // rel literals with it — the same `target="_blank" rel="noopener noreferrer"` every
  // renderer that goes through `section-render` already emits (John, 2026-08-13).
  //
  // `noopener` matters and is not ceremony: without it the opened page gets a live
  // `window.opener` handle back to this one and can navigate it somewhere else — reverse
  // tabnabbing, and the visitor never sees the tab they left change underneath them. The
  // old code carried `noopener` with no `target`, which is the harmless half of the pair:
  // nothing to protect against, and no new tab either.
  //
  // Decided by `isOffSite`, not by assuming: `tickets_url` is *usually* absolute, but the
  // fallback is `event_url` and `safeHref` also admits a site-relative path. An internal
  // destination must stay in the same tab.
  const offsite = action && isOffSite(action) ? ` target="_blank" rel="noopener noreferrer"` : "";
  const cta = action
    ? `<a class="tlr-event-cta" href="${escapeHtml(action)}"${offsite}>` +
      `Tickets<span class="tlr-event-cta-context"> for ${escapeHtml(title)}</span></a>`
    : "";
  return (
    `<article class="tlr-event-card">` +
    media +
    `<div class="tlr-event-body">` +
    (when ? `<p class="tlr-event-when">${escapeHtml(when)}</p>` : "") +
    (title ? `<h3 class="tlr-event-title">${escapeHtml(title)}</h3>` : "") +
    (place ? `<p class="tlr-event-where">${escapeHtml(place)}</p>` : "") +
    (blurb ? `<p class="tlr-event-blurb">${escapeHtml(blurb)}</p>` : "") +
    cta +
    `</div>` +
    `</article>`
  );
}

/** The events rail — the feed's own optional title + N cards, in the shared slider shell. */
/**
 * The cards alone — no rail, no heading, no section (BACKLOG-0084).
 *
 * Split out of `renderEventsBlock` so a PANEL can render the same cards in a stack. The rail
 * and the drawer are two containers for one composition; duplicating the mapping is how they
 * would drift, and the empty state is exactly the thing that would be forgotten in the copy.
 */
export function renderEventCards(items: Record_[], count?: number | null): string {
  const limit = count ?? items.length;
  const shown = items.slice(0, Math.max(0, limit));
  // An events feed being empty is NORMAL, not a failure — between programmes there is
  // nothing on sale. Say so plainly rather than rendering a bare rail (BACKLOG-0014).
  return shown.length
    ? shown.map(renderEventCard).join("")
    : `<div class="tlr-feed-empty">No upcoming events right now.</div>`;
}

export function renderEventsBlock(
  name: string,
  items: Record_[],
  count?: number | null,
  title?: string | null,
): string {
  const body = renderEventCards(items, count);
  const heading =
    title && title.trim() ? `<h2 class="tlr-gallery-title">${escapeHtml(title)}</h2>` : "";
  return (
    `<section class="tlr-events" data-feed="${escapeHtml(name)}">` +
    heading +
    sliderShell("tlr-events-scroll", body, "Scroll to previous events", "Scroll to more events") +
    `</section>`
  );
}

/**
 * schema.org `Event` JSON-LD as an `ItemList` — the machine-readable half of the same
 * records the cards render, so the two cannot drift (PQ-5 parity).
 *
 * Returns null when there is nothing to describe, so an empty feed emits no node rather
 * than an empty list claiming content the page does not have.
 */
export function eventJsonLd(items: Record_[]): string | null {
  const nodes = items.map(eventNode).filter((n): n is Record<string, unknown> => n !== null);
  if (nodes.length === 0) return null;
  return serializeJsonLd({
    "@context": "https://schema.org",
    "@type": "ItemList",
    itemListElement: nodes.map((item, i) => ({ "@type": "ListItem", position: i + 1, item })),
  });
}

/** One `Event` node, or null when the record cannot honestly describe an event. */
function eventNode(rec: Record_): Record<string, unknown> | null {
  const name = str(rec, "title").trim();
  const startDate = str(rec, "start_date").trim();
  // Without a name and a start there is no Event — emitting a node anyway would put an
  // anonymous, undated thing into the graph.
  if (!name || !startDate) return null;

  const node: Record<string, unknown> = { "@type": "Event", name, startDate };

  const endDate = str(rec, "end_date").trim();
  if (endDate) node.endDate = endDate;

  const description = str(rec, "description_text").trim();
  if (description) node.description = description;

  const image = safeHref(str(rec, "image"));
  if (image) node.image = image;

  const url = safeHref(str(rec, "event_url"));
  if (url) node.url = url;

  const location = locationNode(rec);
  if (location) node.location = location;

  const offers = offersNode(rec);
  if (offers) node.offers = offers;

  return node;
}

function locationNode(rec: Record_): Record<string, unknown> | null {
  if (rec.is_virtual === true) {
    const url = safeHref(str(rec, "event_url"));
    return url ? { "@type": "VirtualLocation", url } : null;
  }
  const name = str(rec, "venue").trim();
  const address = str(rec, "address").trim();
  if (!name && !address) return null;
  const place: Record<string, unknown> = { "@type": "Place" };
  if (name) place.name = name;
  // A flat string is a valid schema.org address and is what we actually hold — splitting
  // it into PostalAddress parts we never captured would be inventing structure.
  if (address) place.address = address;
  return place;
}

function offersNode(rec: Record_): Record<string, unknown> | null {
  const url = safeHref(str(rec, "tickets_url")) || safeHref(str(rec, "event_url"));
  const availability = str(rec, "availability").trim();
  const validThrough = str(rec, "sales_end_at").trim();
  if (!url && !availability) return null;
  const offer: Record<string, unknown> = { "@type": "Offer" };
  if (url) offer.url = url;
  // Only map values we recognise — an unknown string must not become a schema.org URL.
  if (availability === "InStock" || availability === "SoldOut" || availability === "PreOrder") {
    offer.availability = `https://schema.org/${availability}`;
  }
  if (validThrough) offer.availabilityEnds = validThrough;
  return offer;
}
