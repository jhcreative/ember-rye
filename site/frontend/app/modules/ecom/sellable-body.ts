// The sellable page body (ECOM-FRESH-M2c) — the body a published child of `/shop` renders
// through the ADR-0046 §1 `pageBody` seam, in place of the bare core renderer. A sellable is a
// CORE child page rendered by core's server pipeline, and the seam core exposes to OWN such a
// page's body is `pageBody: (view, ctx) => Promise<string | null>` — an HTML string. So this
// file emits HTML text, not JSX.
//
// ─────────────────────────────────────────────────────────────────────────────
// SECURITY — the ADR-0046 §4 trust boundary (restated where applied, per the security-domain
// comment override):
//
//   EVERY dynamic value below (brand, price, availability, sku) is interpolated through the
//   `html` tagged template core hands us on the render context. That tag escapes every `${}`
//   with the SAME primitive `renderSection` uses (lib/html-escape) — one escaper, so the
//   module and block render boundaries cannot drift. There is NO hand-concatenated dynamic
//   value. A `pageBody` string built without `html` is a review-blocking finding.
//
//   The ONE `RawHtmlValue` input (`blocksHtml`) is CORE-RENDERED and already escaped by core
//   (assembleBlocksBody + renderSection). It arrives pre-marked by `ctx.raw()` at the seam
//   entry (index.ts) — the single raw call site in this template.
//
//   NOTE what is NOT here: no media id is interpolated into an inline-style `url()`. The
//   sellable page's imagery comes from core's own emitters via the authored block body; this
//   template builds no media URL at all. That pattern is a stored-CSS-injection sink and it
//   stays out of this module.
// ─────────────────────────────────────────────────────────────────────────────
//
// ZERO CORE IMPORTS (the blog-post-body.ts posture): the escaping tag and the pre-rendered
// block body are passed IN and their types mirrored structurally, so the composition
// unit-tests standalone — which matters here, because `frontend-react` has no jsdom and no
// component-test tooling: logic that is not extracted to a pure module is testable ONLY
// through Docker.

import type { SellableRead } from "./ecom-api";
import { formatEventStart } from "./event-time";
import { responsiveSrc } from "../../lib/media-url";
import { renderRatingLine } from "../../lib/feed-reviews";
import { matchChoice, toChoices, valueIsAvailable } from "./variant-select";
import { MQ_BELOW_DESKTOP } from "../../lib/breakpoints";
import { quantityAriaLabel } from "./cart-store";

/** Structural mirror of core's `ModulePageRenderContext['html']` (ADR-0046 §1). */
export type HtmlTag = (
  strings: TemplateStringsArray,
  ...values: unknown[]
) => string;

/** Structural mirror of core's `ModuleRawHtml` (ADR-0046 §4) — a core-produced, already
 *  escaped string. `html` inserts one verbatim; nothing else in this file may. */
export interface RawHtmlValue {
  readonly __tlrRaw: string;
}

export interface SellableBodyInput {
  /** Core's auto-escaping tagged template (ctx.html). */
  html: HtmlTag;
  /** The sellable's commerce extension — the ONE read, shared with the JSON-LD half. */
  read: SellableRead;
  /** The authored block body core already rendered and escaped, pre-marked via ctx.raw(). */
  blocksHtml: RawHtmlValue;
  /** The site's IANA timezone, or null when unconfigured (an event renders its time in
   *  this zone; null falls back to UTC and says so). */
  siteTimezone?: string | null;
  /** The page's own title and slug (M3a) — the cart line's cached display data and its link
   *  target. They come from the core page view, not from `sellable_ext`: a sellable IS a page,
   *  and its name is the page's name. */
  title?: string;
  slug?: string;
  /** The page's cover (`thumbnail_media_id`), cached onto the cart line so the drawer can
   *  picture the item beside its name. Null when the page has no cover — the line then
   *  renders without one rather than with a broken image (John, 2026-08-03). */
  thumbMediaId?: string | null;
  /** The page's own gallery, already rendered and escaped by CORE (`ctx.renderGallery`).
   *  Null when no gallery is CHOSEN, or the chosen binding is unknown or empty — the media
   *  column then falls back to the cover, then to the typographic name-cover (ECOM-GAL-01).
   *  The module never builds gallery markup. */
  galleryHtml?: RawHtmlValue | null;
  /** The PITCH (v0.9.83 item 2): the author's fold copy beside the cover, rendered and
   *  escaped by core (`ctx.renderProse`) from the nodes this module stores. Null when none
   *  is written — the fold then degrades to the picture, the price and the controls. */
  pitchHtml?: RawHtmlValue | null;
  /** The shop's TRUST STRIP (BACKLOG-0195) — the merchant's promises, the same on every
   *  product; rendered under the fold and above the authored Sections. Empty → nothing. */
  trustStrip?: readonly { caption: string }[];
  /** The strip's own mark (the shop's `trust_strip_mark_url`, ecom15), else the site's icon
   *  mark (`ctx.siteIconMark`). Null renders the captions alone: the promises still read;
   *  nothing invents an icon. */
  trustStripMark?: string | null;
  siteIconMark?: string | null;
}

/**
 * The event's date line — the single most important fact on the page for this facet.
 *
 * When no site timezone is configured the time still renders, in UTC, WITH the zone named
 * (AC-M2e.07). Showing nothing would make the page useless; showing a bare local-looking
 * hour that is silently wrong would be worse. Naming the zone is the honest third option.
 */
function eventWhen(
  html: HtmlTag,
  startsAt: string,
  siteTimezone: string | null,
): string {
  const when = formatEventStart(startsAt, siteTimezone);
  if (!when.label) return "";
  const suffix = when.unzoned ? " UTC" : "";
  return html`<p class="tlr-sellable__when">
    <time datetime="${when.machine}">${when.label + suffix}</time>
  </p>`;
}

/**
 * The offer rail: price, availability, and the facet's own honest detail.
 *
 * PRICE PARITY (ADR-0058 §4) — the rail renders `read.price_display`, the string the SERVER
 * formatted. It never re-formats `price_cents`, because the JSON-LD half emits that same
 * string: one number, one format, so a buyer and a crawler cannot read different prices. A
 * client-side `toFixed(2)` here would be the exact drift this defends against.
 *
 * AVAILABILITY IS QUIET WHEN HEALTHY (ADR-0058 §4) — `availability.display` is `null` for a
 * comfortable stock level and for an offered service, and this renders NOTHING in that case.
 * There is deliberately no "In stock" badge: a scarcity cue is signal, a health badge is noise
 * (PQ-2). The one string shown is the server's, so the visible cue and the schema.org token
 * cannot disagree.
 */
function offerRail(
  html: HtmlTag,
  read: SellableRead,
  siteTimezone: string | null,
  withWhen = true, // false in the booking panel, which leads with the time (BACKLOG-0558)
): string {
  // EVERY user-visible sentence is composed as ONE string and interpolated ONCE.
  //
  // This is not a style preference — it is load-bearing. A multi-line tagged template puts the
  // source file's indentation INTO the emitted HTML, so Prettier reflowing this file silently
  // changes what a visitor reads ("plus $5.00 shipping" became "plus $5.00\n   shipping" the
  // first time it ran). Rendered output must never depend on source formatting. Keep each
  // sentence a single interpolation and the markup stays stable under any formatter.
  const availabilityNote = read.availability.display;
  const availability = availabilityNote
    ? html`<p class="tlr-sellable__availability">${availabilityNote}</p>`
    : "";

  // No shipping note on the page since ecom08: shipping is per ORDER, tiered by how many
  // items are in the box (ADR-0091 §2), so no single item can state its own cost. The
  // buyer sees the shipping line at checkout, computed server-side from the whole cart.

  const when =
    read.sellable_kind === "event" && withWhen
      ? eventWhen(html, read.starts_at, siteTimezone)
      : "";

  // The price is NOT here any more (John, 2026-09-17): it sits in the buy row, between the
  // choice that decides it and the count — "metal, price, qty, Buy now, Add to cart" reads as
  // one sentence. The rail keeps what is a note rather than a control: the event's time and
  // the server's availability words ("2 left", "Sold out").
  return html`<div class="tlr-sellable__rail">
    ${rawJoin([when, availability])}
  </div>`;
}

/**
 * Join fragments THAT WERE THEMSELVES produced by `html`.
 *
 * This is the one place strings are concatenated, and it is safe precisely because every input
 * is already an escaped `html` result or the empty string — never a raw dynamic value. It
 * exists so an omitted optional slot contributes nothing rather than an empty element (PQ-5:
 * a field that does not apply is ABSENT, not blank).
 */
function rawJoin(fragments: string[]): { __tlrRaw: string } {
  return { __tlrRaw: fragments.filter(Boolean).join("") };
}

/**
 * The maximum a buyer may take of this sellable — the cap the cart clamps to.
 *
 * The server's own numbers, never a guess: units for a good, seats for an event. A service is
 * uncapped (`null`) because it has no countable resource at all — that is what makes it the
 * null facet (ADR-0058). M3c turns these into a real reservation at checkout; here the cap is
 * only politeness, stopping a buyer building a basket the server will refuse.
 */
function maxQtyFor(read: SellableRead): number | null {
  if (read.sellable_kind === "physical_good") return read.inventory_units;
  if (read.sellable_kind === "event") return read.capacity;
  return null;
}

/**
 * The option selectors — one per option set, in the author's order (ECOM-FRESH-M2g).
 *
 * A NATIVE `<select>`, deliberately. It is keyboard-operable, pointer-operable and
 * screen-reader-operable before we write a line (PQ-10 / AC-M2g.07), it is what a phone
 * turns into a proper picker, and a hand-rolled listbox would be 200 lines to reach the
 * same place. A choice, not a form: no asterisks, no validation shouting — the buy control
 * simply waits until a choice is made.
 *
 * NOTHING IS PRE-SELECTED. A default size is how someone buys the wrong one without
 * noticing; the placeholder names the question instead, and the enhancer keeps the button
 * disabled until every set is answered.
 *
 * A value whose every combination is gone is DISABLED and says so in its own label — the
 * per-option honesty AC-M2g.06 asks for. With two sets that is subtler than it looks:
 * Small is only gone when every colour of Small is gone, which `valueIsAvailable` decides.
 */
/**
 * QUANTITY and the option selects, on one row (John, 2026-08-03) — the bottom-left of the
 * detail column, with the variants beside it.
 *
 * There was no quantity control on a product page before this: a buyer could only add one and
 * then change it in the drawer. `addLine` has always taken a quantity, so the control is the
 * missing half rather than a new mechanism.
 *
 * The unit lives in the ACCESSIBLE name — seats for an event, bookings for a service, items
 * for a good — because the visible caption is the same "QTY" the cart uses, and a
 * screen-reader user gets none of the help the layout gives everyone else.
 */
/** The row's INFORMATION cells — the choice and the price it decides. Rendered for everyone
 *  (a crawler that runs no script, a visitor with JavaScript off, the first paint). */
function informationCells(html: HtmlTag, read: SellableRead): string {
  // An event's price is per seat, and says so (BACKLOG-0558, N1); the number is the server's.
  const per = read.sellable_kind === "event" ? html`<span class="tlr-sellable__per">per seat</span>` : "";
  const price = html`<p class="tlr-sellable__price">${read.price_display}${rawJoin([per])}</p>`;
  return html`${rawJoin([variantSelectors(html, read), price])}`;
}

/** The row's CONTROL cells — qty, the add-on, the verbs. These cannot work without the cart's
 *  script, so `buyControls` wraps them in a group that arrives `hidden` and is revealed by the
 *  enhancer (PQ-5 — no dead button). */
function controlCells(
  html: HtmlTag,
  read: SellableRead,
  maxQty: number | null,
  verbs: string,
): string {
  // No visible "QTY" caption (BACKLOG-0192, John 2026-09-21: "remove 'qty' label") — the box
  // says what it is by its value and its place between the price and the verbs (PQ-2). The
  // <label> stays as the click target; the accessible name is the aria-label with the unit.
  // An event's count is SEATS, said on the control as well as to a screen reader (BACKLOG-0558,
  // N1): a buyer choosing how many people come should not have to infer it from the box.
  const caption =
    read.sellable_kind === "event" ? html`<span class="tlr-sellable__qty-caption">Seats</span>` : "";
  const qty = html`<label class="tlr-sellable__qty">
    ${rawJoin([caption])}
    <input
      class="tlr-sellable__qty-input"
      type="number"
      inputmode="numeric"
      min="1"
      max="${maxQty === null ? "" : String(maxQty)}"
      value="1"
      data-tlr-qty
      aria-label="${quantityAriaLabel(read.sellable_kind)}"
    />
  </label>`;
  return html`<div class="tlr-sellable__controls" hidden data-tlr-controls>
    ${rawJoin([qty, addonCell(html, read), verbs])}
  </div>`;
}

/**
 * The add-on (John, 2026-09-17): "add a chain?" as a checkbox in the row. Checked, Add/Buy
 * put the add-on in the cart as its OWN line — same qty as the product, at the add-on's own
 * price, removable on its own. The data attributes are the cart line's inputs, escaped like
 * every other value here; the enhancer reads them and knows nothing about chains.
 *
 * A sold-out add-on is shown, disabled, and says so (PQ-5) — the checkbox stays a checkbox.
 * The price is the add-on's own server string (parity rule, ADR-0058 §4).
 */
function addonCell(html: HtmlTag, read: SellableRead): string {
  const a = read.addon;
  if (!a) return "";
  const out = a.availability.schema_org !== "InStock";
  const text = out
    ? `add ${a.title}? — ${a.availability.display ?? "unavailable"}`
    : `add ${a.title}?`;
  const input = out
    ? html`<input type="checkbox" class="tlr-sellable__addon-input" disabled />`
    : html`<input
        type="checkbox"
        class="tlr-sellable__addon-input"
        data-tlr-addon
        data-addon-page-id="${a.page_id}"
        data-addon-slug="${a.slug}"
        data-addon-title="${a.title}"
        data-addon-kind="${a.sellable_kind}"
        data-addon-price-cents="${String(a.price_cents)}"
        data-addon-price-display="${a.price_display}"
        data-addon-thumb="${a.image_media_id ?? ""}"
      />`;
  return html`<label class="tlr-sellable__addon"
    >${rawJoin([input])}<span class="tlr-sellable__addon-text"
      >${text}
      <span class="tlr-sellable__addon-price">+${a.price_display}</span></span
    ></label
  >`;
}

/**
 * The selection the page LOADS with — the author's first available value per set (John,
 * 2026-09-17: "silver preselected") — and the cover that selection resolves (ECOM-VAR-01).
 * One function, because the selectors, the cart line's cached thumb and the media column
 * must all describe the same initial state; the enhancer then keeps them in step.
 */
export function initialSelection(read: SellableRead): {
  selection: (string | null)[];
  image: string | null;
} {
  const choices = toChoices(read.offers);
  const selection = read.option_sets.map(
    (set, index) => set.values.find((v) => valueIsAvailable(choices, index, v)) ?? null,
  );
  const chosen = matchChoice(choices, selection);
  return { selection, image: chosen?.image ?? null };
}

function variantSelectors(html: HtmlTag, read: SellableRead): string {
  if (read.option_sets.length === 0) return "";
  const choices = toChoices(read.offers);
  const { selection } = initialSelection(read);
  const blocks = read.option_sets.map((set, index) => {
    // THE AUTHOR'S FIRST AVAILABLE VALUE IS PRESELECTED (John, 2026-09-17: "silver preselected").
    // This supersedes M2g's "pre-selects nothing" for the storefront: the row is live on load
    // and the buyer changes a default rather than answering a question. The author's order is
    // the default — put the value you sell most first. A set with nothing available preselects
    // nothing, and the buy control stays disabled by buyState. A price-only set (ECOM-VAR-01)
    // renders exactly like a counted one: its values are never unavailable on their own.
    const first = selection[index];
    const options = set.values.map((value) => {
      const live = valueIsAvailable(choices, index, value);
      // The label carries the reason. A visually struck-out option that reads the same to
      // a screen reader would be a cue only some buyers get.
      const label = live ? value : `${value} — unavailable`;
      if (!live)
        return html`<option value="${value}" disabled>${label}</option>`;
      return value === first
        ? html`<option value="${value}" selected>${label}</option>`
        : html`<option value="${value}">${label}</option>`;
    });
    // The native <select> is the SOURCE OF TRUTH (its value is what the cart reads); the
    // enhancer (option-select.ts) dresses it as the Select primitive's public twin — a
    // combobox trigger + listbox — and writes back into it. No JS → a native select, working.
    const labelId = `tlr-option-label-${index}`;
    return html`<div class="tlr-sellable__option">
      <span class="tlr-sellable__option-label" id="${labelId}">${set.key}</span>
      <select
        class="tlr-sellable__option-select"
        data-tlr-variant="${set.key}"
        aria-labelledby="${labelId}"
      >
        ${rawJoin(options)}
      </select>
    </div>`;
  });
  return html`<div class="tlr-sellable__options">${rawJoin(blocks)}</div>`;
}

/**
 * The buy controls — WHICH control appears is a property of the FACET (John, 2026-07-31).
 *
 *   physical · event  →  Add to cart + Buy now   (a shirt and two seats share a basket)
 *   service           →  Buy now only            (a $500 planning fee is a conversation,
 *                                                 not an impulse basket item)
 *
 * The rule lives here, in the module, rather than in a per-sellable toggle: one less thing for
 * an author to get wrong, and the facet already knows what it is (AC-M3a.01).
 *
 * UNAVAILABLE IS ONE DISABLED CONTROL THAT SAYS WHY (AC-M3a.04). The judgment is the SERVER's
 * — `availability.schema_org`, the same signal the Offer node emits — so the page cannot offer
 * a button for something the structured data calls OutOfStock. Re-deriving it here from
 * `inventory_units`/`capacity`/the clock would be a second opinion, and the event facet is
 * exactly where two clocks disagree (ADR-0058 §5 rule 8: one signal, one answer).
 *
 * THE CONTROLS ARE `hidden` UNTIL THE ENHANCER RUNS. A cart lives in `localStorage`, so qty,
 * the add-on and the verbs genuinely cannot work without JavaScript — and a button that does
 * nothing when clicked is the fake-affordance PQ-5 forbids. The CHOICE and the PRICE are not
 * controls in that sense and render for everyone. (Until 2026-09-17 the whole group was hidden
 * and the price lived in the rail; when the price moved into the row the split became
 * necessary — Cesar's review caught the first cut hiding the price from a JS-off reader.)
 *
 * The line's display data rides on the WRAPPER, once — the buttons carry only their verb. Two
 * buttons repeating seven data attributes is the kind of duplication that drifts (PQ-4), and
 * the enhancer reads the wrapper via `closest()` regardless of which verb was pressed.
 */
/**
 * The pitch beside the cover — the author's own fold copy, whole (v0.9.83 item 2). No
 * budget, no "More": what the author wrote on the Sellable tab is what the buyer reads.
 * (Until 2026-09-20 this was the lead Section's opening under a 520-character budget with a
 * CSS-only disclosure past it — ECOM-PDP-01, superseded.) Empty string when there is none.
 */
function pitch(html: HtmlTag, input: SellableBodyInput): string {
  if (!input.pitchHtml) return "";
  return html`<div class="tlr-sellable__pitch">${input.pitchHtml}</div>`;
}

/**
 * Stars + "N reviews" — the SAME primitive the /shop card and the home hero draw
 * (`renderRatingLine`, core's), from the SAME derivation (BACKLOG-0153), so the page and the
 * card cannot disagree. Nothing at all when the page places no rated reviews: an honest
 * absence, never zero stars (John, 2026-09-17: "same as card" — stars + count, no number).
 *
 * WHERE: the first thing in the body, centred, directly under core's h1 + subtitle band —
 * John, 2026-09-17: "move stars/review count up out of the hero text block into the header
 * after the h1/subtitle combo, keep centered like them". The band is core's and the module
 * owns only the body, so the line is the body's first element and the stylesheet tucks it up
 * to read as the band's third line — no core change, no second heading.
 */
function ratingLine(html: HtmlTag, read: SellableRead): string {
  const avg = read.rating_average;
  const count = read.rating_count;
  if (
    avg === null ||
    avg === undefined ||
    count === null ||
    count === undefined ||
    count <= 0
  )
    return "";
  // A LINK, not a note (John, 2026-09-17): the count jumps to the page's reviews section —
  // `#reviews`, the id core gives the first placed reviews feed — wherever the author put it
  // below the fold. Core's scroll-padding clears the sticky header; no script.
  const stars = rawJoin([renderRatingLine(avg, count)]);
  const link = html`<a class="tlr-sellable__rating-link" href="#reviews"
    >${stars}</a
  >`;
  return html`<p class="tlr-sellable__rating">${rawJoin([link])}</p>`;
}

function buyControls(html: HtmlTag, input: SellableBodyInput): string {
  const { read, title = "", slug = "" } = input;
  const unavailable = read.availability.schema_org !== "InStock";

  if (unavailable) {
    // The server's own words for WHY ("Out of stock", "Sold out", "Unavailable"). The fallback
    // is never expected — availability.display is non-null whenever the schema token is
    // OutOfStock — but a bare disabled button with no label would be the one failure this AC
    // exists to prevent.
    const reason = read.availability.display ?? "Unavailable";
    // The price stays on a sold-out page (it did when the rail carried it): what it costs and
    // that it is gone are both true, and a shopper comparing metals wants both.
    return html`<div class="tlr-sellable__buy tlr-sellable__buy--out">
      <p class="tlr-sellable__price">${read.price_display}</p>
      <button type="button" class="tlr-sellable__cta" disabled>
        ${reason}
      </button>
    </div>`;
  }

  const addToCart =
    read.sellable_kind === "service"
      ? ""
      : html`<button
          type="button"
          class="tlr-sellable__cta tlr-sellable__cta--add"
          data-tlr-cart-add
        >
          Add to cart
        </button>`;

  // ONE ROW, in reading order (John, 2026-09-17): the choice → the price it decides → how many
  // → the add-on → the verbs. The two verbs are one cell (.tlr-sellable__verbs) so a wrap moves
  // them down together, flush left — the F-shaped pattern — never one verb orphaned.
  const verbs = html`<div class="tlr-sellable__verbs">
    <button
      type="button"
      class="tlr-sellable__cta tlr-sellable__cta--buy"
      data-tlr-cart-buy
    >
      Buy now
    </button>
    ${rawJoin([addToCart])}
  </div>`;

  const maxQty = maxQtyFor(read);
  // The priced matrix, embedded once. The enhancer needs a combination's price and
  // availability the instant a select changes, and a round trip per keystroke would make
  // choosing a size feel like loading a page. Escaped as an attribute value like every
  // other dynamic value here — there is no hand-built string in this file.
  const matrix =
    read.offers.length > 0 ? JSON.stringify(toChoices(read.offers)) : "";
  // The cart line caches the cover the buyer is LOOKING AT (ECOM-VAR-01 R2): a value's
  // picture when the loaded selection has one, else the page's cover. The enhancer rewrites
  // it as the selection changes; the server's is the JS-off truth.
  const initialThumb = initialSelection(read).image ?? input.thumbMediaId ?? "";
  return html`<div
    class="tlr-sellable__buy"
    data-tlr-line
    data-variants="${matrix}"
    data-page-id="${read.page_id}"
    data-slug="${slug}"
    data-title="${title}"
    data-kind="${read.sellable_kind}"
    data-price-cents="${String(read.price_cents)}"
    data-price-display="${read.price_display}"
    data-max-qty="${maxQty === null ? "" : String(maxQty)}"
    data-thumb="${initialThumb}"
    data-thumb-default="${input.thumbMediaId ?? ""}"
  >
    ${rawJoin([
      informationCells(html, read),
      controlCells(html, read, maxQty, verbs),
    ])}
  </div>`;
}

/**
 * Compose the sellable page's body: the offer rail, then the author's blocks.
 *
 * The rail leads because the offer is the page's purpose and the top of the viewport belongs to
 * content rather than chrome (PQ-9). Core's `<h1>` is already above this — the module owns the
 * BODY, not the page heading, which is why no title is emitted here (a second h1 was the
 * documented seeded-page offender).
 */
export function buildSellableBody(input: SellableBodyInput): string {
  const { html, read, blocksHtml, siteTimezone = null, title = "" } = input;

  // THE FOLD: the product's picture beside its pitch, its price and its buy controls
  // (John, 2026-08-03). Two columns on a wide screen, one below 1024 — see sellable.scss.
  //
  // The pitch is the author's own field (v0.9.83 item 2); the WHOLE authored body renders
  // below it, in order — no Section is lifted, split or budgeted any more.
  const pitchHtml = pitch(html, input);
  // `below` is interpolated DIRECTLY, not through `rawJoin` — it is a core-marked raw value,
  // and `rawJoin` takes plain strings. The tag understands both.
  const below: RawHtmlValue | string = blocksHtml;

  // THE BOOKING PANEL (BACKLOG-0558, N1: Jony's sign-off blocker). An event reads top to bottom
  // as one decision: the night, when, what a seat costs, how many seats, Buy now. So for an event
  // the time leads the panel (out of the rail), the panel sits at the top of the column under the
  // night's name rather than pinned to the picture's foot, and the pitch follows it. Every other
  // kind keeps the fold it had.
  const isEvent = read.sellable_kind === "event";
  const detail = isEvent
    ? html`<div class="tlr-sellable__detail tlr-sellable__detail--booking">
        <div class="tlr-sellable__booking">
          ${rawJoin([
            title ? html`<p class="tlr-sellable__booking-name">${title}</p>` : "",
            eventWhen(html, read.starts_at, siteTimezone),
            buyControls(html, input),
            offerRail(html, read, siteTimezone, false),
          ])}
        </div>
        ${rawJoin([pitchHtml])}
      </div>`
    : html`<div class="tlr-sellable__detail">
    ${rawJoin([pitchHtml])}
    <div class="tlr-sellable__foot">
      ${rawJoin([
        buyControls(html, input),
        offerRail(html, read, siteTimezone),
      ])}
    </div>
  </div>`;

  return html`<div
    class="tlr-sellable"
    data-sellable-kind="${read.sellable_kind}"
  >
    ${rawJoin([ratingLine(html, read)])}
    <div class="tlr-sellable__offer tlr-layout-wide">
      ${rawJoin([mediaColumn(html, input), detail])}
    </div>
    ${rawJoin([trustStrip(html, input)])}
    ${below}
  </div>`;
}

/**
 * The trust strip (BACKLOG-0195): the brand's mark over a caption × N, no links, no clicks
 * (John). A `<ul>` of `<li>` with a DECORATIVE mark — the accessible tree reads the captions
 * as a list and nothing else (PQ-6). The captions are the merchant's words, verbatim, upper-
 * cased by CSS. It sits between the fold and the Sections because it is the second thing the
 * eye lands on after the price, and it is the same on every product so it reads as trust,
 * not as copy. Rendered server-side like the rest of the fold; no script.
 */
function trustStrip(html: HtmlTag, input: SellableBodyInput): string {
  const items = input.trustStrip ?? [];
  if (items.length === 0) return "";
  // The shop's own mark first (John, 2026-09-22: Rockstar's strip wants the star cluster,
  // not the header's mortar-and-pestle); the site mark is the fallback a shop gets for free.
  const mark = input.trustStripMark ?? input.siteIconMark ?? null;
  // The mark is a nested fragment the tag already escaped once; `rawJoin` marks it so the
  // outer template does not escape it again (the same idiom every helper in this file uses).
  const markHtml = mark
    ? html`<img class="tlr-trust__mark" src="${mark}" alt="" width="40" height="40" loading="lazy" />`
    : "";
  const rows = items.map(
    (item) => html`<li class="tlr-trust__item">
      ${rawJoin([markHtml])}
      <span class="tlr-trust__caption">${item.caption}</span>
    </li>`,
  );
  return html`<ul class="tlr-trust tlr-layout-wide" aria-label="What you can count on">
    ${rawJoin(rows)}
  </ul>`;
}

/**
 * The left column — the product's picture, in fallback order (John, 2026-08-03).
 *
 *   1. the page's gallery, rendered by CORE and handed over as raw markup;
 *   2. else its cover image, the whole photo at an allowlisted width (square + contain in CSS);
 *   3. else the typographic name-cover, the same treatment the album grid falls back to.
 *
 * NO MEDIA ID IS EVER INTERPOLATED INTO CSS. The cover is an `<img src>` built by core's own
 * `responsiveSrc`; an id in an inline `style="url()"` is a stored-injection sink and the one
 * place this app has already been caught doing it.
 */
function mediaColumn(html: HtmlTag, input: SellableBodyInput): string {
  const { galleryHtml, thumbMediaId, title, read } = input;

  // THE PICTURE FOLLOWS THE CHOICE (ECOM-VAR-01, 1a). When any offer carries a value's
  // picture, the column holds TWO things: the choice cover — an <img> the enhancer re-points
  // as the selection changes — and the default (gallery / cover / name-cover) it stands in
  // for. Whichever the LOADED selection resolves is visible; the other is `hidden`. The
  // server decides the first frame so a buyer on a preselected gold pendant sees gold before
  // any script runs, and a JS-off reader sees the right picture for the default choice.
  const anyValueImage = read.offers.some((o) => o.image_media_id !== null);
  if (anyValueImage) {
    const { image } = initialSelection(read);
    const choiceSrc = image ? responsiveSrc(image, 400) : "";
    const choiceSrc2x = image ? responsiveSrc(image, 900) : "";
    const choice = image
      ? html`<img
          class="tlr-sellable__cover tlr-sellable__cover--choice"
          data-tlr-choice-cover
          src="${choiceSrc}"
          srcset="${`${choiceSrc} 400w, ${choiceSrc2x} 900w`}"
          sizes="${MQ_BELOW_DESKTOP} 92vw, 440px"
          alt=""
          decoding="async"
        />`
      : html`<img
          class="tlr-sellable__cover tlr-sellable__cover--choice"
          data-tlr-choice-cover
          alt=""
          decoding="async"
          hidden
        />`;
    const fallback = defaultMedia(html, galleryHtml, thumbMediaId, title);
    const standIn = image
      ? html`<div data-tlr-default-cover hidden>${rawJoin([fallback])}</div>`
      : html`<div data-tlr-default-cover>${rawJoin([fallback])}</div>`;
    return html`<div class="tlr-sellable__media">
      ${rawJoin([choice, standIn])}
    </div>`;
  }

  return html`<div class="tlr-sellable__media">
    ${rawJoin([defaultMedia(html, galleryHtml, thumbMediaId, title)])}
  </div>`;
}

/** The column's DEFAULT picture, in fallback order — what a sellable without value images
 *  has always shown, and what a value without a picture falls back to. */
function defaultMedia(
  html: HtmlTag,
  galleryHtml: RawHtmlValue | null | undefined,
  thumbMediaId: string | null | undefined,
  title: string | undefined,
): string {
  if (galleryHtml) {
    return html`${galleryHtml}`;
  }

  if (thumbMediaId) {
    // NO FOCAL POINT, deliberately: an authored focal point is a HERO concern and every
    // other surface auto-centres (the mobile-image standard). The shop card and the cart
    // thumbnail already centre this same cover, so passing one here would make the product
    // page the only place it is framed differently.
    // Uncropped renditions (`?w=`): the cover is the WHOLE photo centred in a square by the
    // stylesheet's `object-fit: contain` — one product-picture rule on every surface
    // (John, 2026-09-08). No focal point either: nothing is cut, so nothing needs centring.
    const src = responsiveSrc(thumbMediaId, 400);
    const src2x = responsiveSrc(thumbMediaId, 900);
    // alt="" — the <h1> above already names the product, and a screen reader hearing the
    // name twice per page is worse off than one that hears it once.
    return html`<img
      class="tlr-sellable__cover"
      src="${src}"
      srcset="${`${src} 400w, ${src2x} 900w`}"
      sizes="${MQ_BELOW_DESKTOP} 92vw, 440px"
      alt=""
      decoding="async"
    />`;
  }

  // Nothing to show. The name IS the cover — aria-hidden, because the h1 already said it.
  return html`<div class="tlr-sellable__cover-type" aria-hidden="true">
    ${title ?? ""}
  </div>`;
}
