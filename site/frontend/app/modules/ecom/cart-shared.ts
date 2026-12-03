// What every part of the cart shares: its ids and constants, its types, `cartState`, and the helpers that read a buy wrapper and the stored cart.
// Part of the cart's DOM half, split out of cart-enhance.ts (BACKLOG-0233) — read THE ENHANCER
// TRAP note at the top of that file before changing anything here.

import {
  type CartLine,
  type CartStorage,
  loadCart,
  saveCart,
  type VariantPair,
} from "./cart-store";
import type { CheckoutResult } from "./ecom-api";
import type { CheckoutStep, ShippingFields } from "./checkout-flow";
import type { EmailStepInfo, GiftState } from "./checkout-extras";
import type { PaymentConfig } from "./payment-mount";
import { buyState, type VariantChoice } from "./variant-select";
import { MQ_BELOW_DESKTOP } from "../../lib/breakpoints";

export const DRAWER_ID = "tlr-cart-drawer";
export const BUTTON_ID = "tlr-cart-button";
// One currency per cart, and it is the site's. Every sellable on one instance shares it
// (`sellable_ext.currency` defaults USD site-wide), so the subtotal takes the first line's
// rather than pretending to convert between two — a mixed-currency subtotal would be a made-up
// number, and inventing one is worse than not showing it.
export const DEFAULT_CURRENCY = "USD";

// A media id is a uuid and nothing else. It is interpolated into an `<img src>` below, so it
// is shape-checked at the edge exactly as the backend's write schemas do — a cover id is not
// a place to accept arbitrary text (see the `media_id` url() sink note in the threat model).
const MEDIA_ID_SHAPE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The checkout flow's state, or null when the drawer is showing the cart (M3b).
 *  Declared up here because `renderDrawer` below dispatches on it — a `let` declared
 *  further down would be in its temporal dead zone at that point. */
export interface CheckoutState {
  step: CheckoutStep;
  email: string;
  shipping: ShippingFields;
  greetingName: string | null;
  submitting: boolean;
  error: string | null;
  result: CheckoutResult | null;
  /** The issued form token, once the processor has handed one over (M4 hosted shape). */
  paymentToken: { token: string; form_url: string } | null;
  /** The installed processor's public mount config (M5 in-page shape), or null. */
  paymentConfig: PaymentConfig | null;
  /** True once a token has been sent to `/pay` and we are waiting on the server. */
  charging: boolean;
  /** BACKLOG-0369 — true while Back is letting go of the hold. Back and Pay wait for it, and a
   *  card token that arrives meanwhile is dropped (the cold review's S2). */
  releasing?: boolean;
  /** A neutral thing the buyer should know — not a failure, so not `error` (which is red
   *  and role="alert"). Cleared by the next step change. */
  notice: string | null;
  /** What the SERVER said the transaction is after payment — never what the iframe said. */
  paidState: string | null;
  /** The coupon code as typed on the review step (ecom08). Sent only when non-blank; the
   *  server normalises and judges it, and a refusal comes back as a named error here. */
  couponCode: string;
  /** The buyer's note to the shop, as typed on the review step (BACKLOG-0324). In memory only:
   *  never written to the cart's localStorage. Sent trimmed, and only when non-blank. */
  note: string;
  /** BACKLOG-0325/0370 — "Gift?", the card and the shop's placeholder for it. In memory only. */
  gift: GiftState;
  /** BACKLOG-0337 — the email step's receipt line and consent, from `GET /checkout/terms`. */
  emailStep: EmailStepInfo;
}

/**
 * The cart's state that more than one of its files reads or writes (BACKLOG-0233). These were
 * module-level `let`s while the cart was one file; an ES module cannot reassign another module's
 * binding, so the split holds them in one object shared by reference. Each property is exactly
 * the `let` it replaced, with the same type and the same initial value.
 */
export const cartState: {
  checkout: CheckoutState | null;
  /** See the payment mount note above `releasePaymentMount()`: built once, re-appended, never re-created. */
  paymentMountEl: HTMLElement | null;
} = {
  checkout: null,
  paymentMountEl: null,
};

function storage(): CartStorage | null {
  try {
    return window.localStorage;
  } catch {
    // Storage denied (private mode, blocked cookies). The page keeps working; the cart just
    // cannot persist. Better a cart that forgets than a page that throws.
    return null;
  }
}

export function read(): CartLine[] {
  const s = storage();
  return s ? loadCart(s) : [];
}

export function write(lines: CartLine[]): void {
  const s = storage();
  if (s) saveCart(s, lines);
}

/** The priced matrix the page embedded, or an empty list for a variant-less sellable. */
function choicesFor(wrapper: HTMLElement): VariantChoice[] {
  const raw = wrapper.dataset.variants;
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as VariantChoice[]) : [];
  } catch {
    // A mangled matrix must not take the page down: the buyer sees the base price and the
    // server refuses anything that does not add up (AC-M3b.08). Failing OPEN here would be
    // the wrong direction; failing quiet and letting the server decide is the right one.
    return [];
  }
}

/** The buyer's current selection, in the author's option-set order. */
function selectionIn(wrapper: HTMLElement): (string | null)[] {
  return [
    ...wrapper.querySelectorAll<HTMLSelectElement>("[data-tlr-variant]"),
  ].map((select) => select.value || null);
}

/**
 * Keep the price, the cue and the buy control in agreement (ECOM-FRESH-M2g).
 *
 * ONE function, because a page showing "$32.00" beside an enabled button for a sold-out
 * size is exactly the contradiction that makes a shop feel broken. It also rewrites the
 * wrapper's cached price so a cart line takes the chosen combination's number — display
 * data only; the server re-prices every line at checkout regardless.
 */
export function syncVariantSelection(wrapper: HTMLElement): void {
  const choices = choicesFor(wrapper);
  if (choices.length === 0) return;

  const state = buyState(choices, selectionIn(wrapper));

  for (const button of wrapper.querySelectorAll<HTMLButtonElement>(
    "[data-tlr-cart-add], [data-tlr-cart-buy]",
  )) {
    button.disabled = !state.enabled;
  }

  if (state.priceCents !== null && state.priceDisplay) {
    wrapper.dataset.priceCents = String(state.priceCents);
    wrapper.dataset.priceDisplay = state.priceDisplay;
    const rail = wrapper.parentElement?.querySelector<HTMLElement>(
      ".tlr-sellable__price",
    );
    // The SERVER's string for this combination, rendered verbatim — the same parity rule
    // the rail follows for a variant-less sellable (ADR-0058 §4).
    if (rail) rail.textContent = state.priceDisplay;
  }

  let note = wrapper.querySelector<HTMLElement>(".tlr-sellable__option-note");
  if (state.note) {
    if (!note) {
      note = document.createElement("p");
      note.className = "tlr-sellable__option-note";
      note.setAttribute("role", "status");
      wrapper.appendChild(note);
    }
    note.textContent = state.note;
  } else if (note) {
    note.remove();
  }

  syncChoiceCover(wrapper, state.image);
}

/**
 * THE PICTURE FOLLOWS THE CHOICE (ECOM-VAR-01, 1a). The server rendered the loaded selection's
 * cover; from here the enhancer keeps the fold and the cart line on the same picture the
 * server would have chosen — `state.image` is the offer's RESOLVED cover, decided once on
 * the server, so nothing here re-derives which set's picture wins.
 *
 * The id goes into an `<img src>` and nowhere else — never CSS — and only when UUID-shaped,
 * the same edge rule `lineFromWrapper` applies to the cached thumb.
 */
function syncChoiceCover(wrapper: HTMLElement, image: string | null): void {
  const safe = image !== null && MEDIA_ID_SHAPE.test(image) ? image : null;
  // The cart line caches what the buyer is looking at: a value's picture, else the page's.
  wrapper.dataset.thumb = safe ?? wrapper.dataset.thumbDefault ?? "";

  const fold = wrapper.closest<HTMLElement>(".tlr-sellable");
  const choice = fold?.querySelector<HTMLImageElement>(
    "[data-tlr-choice-cover]",
  );
  const standIn = fold?.querySelector<HTMLElement>("[data-tlr-default-cover]");
  if (!choice || !standIn) return; // no value images on this sellable — nothing to swap
  if (safe) {
    const src = `/api/media/${safe}?w=400`;
    if (choice.getAttribute("src") !== src) {
      choice.src = src;
      choice.srcset = `${src} 400w, /api/media/${safe}?w=900 900w`;
      choice.sizes = `${MQ_BELOW_DESKTOP} 92vw, 440px`;
    }
    choice.hidden = false;
    standIn.hidden = true;
  } else {
    choice.hidden = true;
    standIn.hidden = false;
  }
}

/** The display data the wrapper carries (M3a) — everything the cart caches for a line. */
export function lineFromWrapper(el: HTMLElement): Omit<CartLine, "qty"> | null {
  const d = el.dataset;
  const pageId = d.pageId;
  const priceCents = Number(d.priceCents);
  if (!pageId || !Number.isFinite(priceCents)) return null;
  const kind = d.kind;
  if (kind !== "service" && kind !== "physical_good" && kind !== "event")
    return null;
  const maxQty =
    d.maxQty === "" || d.maxQty === undefined ? null : Number(d.maxQty);
  return {
    page_id: pageId,
    slug: d.slug ?? "",
    title: d.title ?? "",
    sellable_kind: kind,
    price_cents: priceCents,
    price_display: d.priceDisplay ?? "",
    // Variants have no selector yet (M2g builds it). The shape is here so the line's IDENTITY
    // is already variant-aware — the reason M2g was scoped before this story rather than after.
    variant: readVariant(el),
    // A UUID-SHAPED value only. This id ends up in an `<img src>`, and an attribute a page
    // author can influence has no business reaching a URL unchecked — the same edge rule the
    // write schemas apply to `media_id`. Anything else is treated as "no cover".
    thumb: MEDIA_ID_SHAPE.test(d.thumb ?? "") ? (d.thumb as string) : null,
    max_qty: maxQty === null || Number.isFinite(maxQty) ? maxQty : null,
  };
}

/** The add-on's cart line, from the checkbox the server rendered (sellable-body.ts
 *  `addonCell`). Same shape as any line; no variant (an add-on has none); no cap here — the
 *  server's reservation is the truth at checkout. Null if the attributes are not a line. */
export function addonLineFrom(box: HTMLElement): Omit<CartLine, "qty"> | null {
  const d = box.dataset;
  const cents = Number(d.addonPriceCents);
  const kind = d.addonKind;
  if (
    !d.addonPageId ||
    !d.addonSlug ||
    !d.addonTitle ||
    !Number.isFinite(cents) ||
    kind !== "physical_good"
  )
    return null;
  return {
    page_id: d.addonPageId,
    slug: d.addonSlug,
    title: d.addonTitle,
    sellable_kind: "physical_good",
    price_cents: cents,
    price_display: d.addonPriceDisplay ?? "",
    variant: [],
    // Same edge rule as `lineFromWrapper`: UUID-shaped or it is "no cover" — the value ends
    // up in an `<img src>`.
    thumb: MEDIA_ID_SHAPE.test(d.addonThumb ?? "")
      ? (d.addonThumb as string)
      : null,
    max_qty: null,
  };
}

/** The selected option pairs, when the page has a selector (M2g). Absent today → no pairs. */
function readVariant(el: HTMLElement): VariantPair[] {
  const pairs: VariantPair[] = [];
  for (const select of el.querySelectorAll<HTMLSelectElement>(
    "[data-tlr-variant]",
  )) {
    const key = select.dataset.tlrVariant;
    if (key && select.value) pairs.push({ key, value: select.value });
  }
  return pairs;
}
