// The checkout flow's decisions, extracted from its DOM (ECOM-FRESH-M3b).
//
// Everything here is pure: which steps this cart needs, what is missing before the buyer
// may continue, and what body the POST carries. That split is not decoration — `frontend-react`
// has no jsdom and no component-test tooling, so logic left inside the DOM code is testable
// ONLY through Docker. The rules a buyer actually feels live here, and are unit-tested.

import type { CartLine } from "./cart-store";
import {
  cardReady,
  CHECKOUT_GIFT_WORDS,
  consentVersionForBody,
  type EmailStepInfo,
  type GiftState,
  giftForBody,
  giftOffered,
  noteForBody,
} from "./checkout-extras";

/** The flow John specified (2026-07-31): email first, then only what this cart requires. */
export type CheckoutStep =
  | "email"
  | "shipping"
  | "review"
  | "payment"
  | "done"
  // BACKLOG-0183 — payment could not START: the card form never loaded, or no token came
  // back. Not an ending: nothing was charged and the order is still held, so the drawer says
  // "Hang on" and offers the retry, never "Thank you" and an order number.
  | "blocked";

export interface ShippingFields {
  name: string;
  line1: string;
  line2: string;
  city: string;
  region: string;
  postal_code: string;
  country: string;
}

export const EMPTY_SHIPPING: ShippingFields = {
  name: "",
  line1: "",
  line2: "",
  city: "",
  region: "",
  postal_code: "",
  country: "",
};

/** The two buy verbs a sellable page can render (ECOM-FRESH-M3a). */
export type BuyVerb = "add" | "buy";

/** What the drawer shows when a buy verb is clicked. */
export type BuyDestination = "cart" | "checkout";

/**
 * Which view does this verb open? (ECOM-FRESH-M3d)
 *
 * Add to Cart shows the basket — the buyer is collecting. Buy Now goes straight to checkout,
 * which is the whole reason it exists as a second control (John, 2026-07-31). M3a deferred
 * the divergence because there was no checkout to send anyone to yet, and M3b then shipped
 * one without collecting the deferral: both verbs opened the basket until 2026-08-01.
 *
 * That mattered most where it was least visible. A SERVICE renders Buy Now as its ONLY
 * control, so a $500 planning fee was handing the buyer a basket with a quantity stepper —
 * the exact framing M3a's facet split exists to avoid ("a conversation, not an impulse
 * basket item").
 *
 * Buy Now is a shortcut THROUGH the cart, not around it: the line is still written to the
 * same storage, so a buyer with two items already chosen checks out with all three and the
 * review step says so. One cart, two doors into it.
 */
export function destinationFor(verb: BuyVerb): BuyDestination {
  return verb === "buy" ? "checkout" : "cart";
}

/**
 * Does this cart need an address?
 *
 * ONLY a physical good is shipped (John, 2026-07-31): a service or an event never sees an
 * address field. The server decides this independently at checkout from the facets IT read
 * — this is the client half, so the buyer is never shown a field the sale does not need.
 */
export function needsShipping(lines: CartLine[]): boolean {
  return lines.some(
    (l) => l.sellable_kind === "physical_good" && !l.unavailable,
  );
}

export function stepsFor(lines: CartLine[]): CheckoutStep[] {
  // `payment` sits between review and done and is NOT reached by the Continue button: the
  // order is recorded first, and only a recorded order can be paid for. `submitCheckout`
  // moves there itself when the server hands back a transaction, and a shop with no
  // processor configured goes straight to `done` with the honest unpaid wording (M4).
  return needsShipping(lines)
    ? ["email", "shipping", "review", "payment", "done"]
    : ["email", "review", "payment", "done"];
}

export function nextStep(
  current: CheckoutStep,
  lines: CartLine[],
): CheckoutStep {
  const steps = stepsFor(lines);
  const at = steps.indexOf(current);
  return at < 0 || at === steps.length - 1 ? current : steps[at + 1];
}

export function previousStep(
  current: CheckoutStep,
  lines: CartLine[],
): CheckoutStep | null {
  const steps = stepsFor(lines);
  const at = steps.indexOf(current);
  return at > 0 ? steps[at - 1] : null;
}

/**
 * Is this an address-shaped email?
 *
 * The same conservative check the backend applies at its own edge, for a different reason:
 * here it is so a typo is caught before a round trip, not as a security boundary. The
 * server re-validates regardless — this can only ever be the faster half of the answer.
 */
export function isEmailShaped(value: string): boolean {
  const candidate = value.trim();
  const [local, ...rest] = candidate.split("@");
  if (rest.length !== 1) return false;
  const domain = rest[0];
  return Boolean(
    local &&
    domain &&
    domain.includes(".") &&
    !domain.startsWith(".") &&
    !domain.endsWith(".") &&
    !/\s/.test(candidate),
  );
}

/** Which shipping fields are still missing. `line2` and `region` are deliberately absent:
 *  plenty of correct addresses have neither, and demanding one makes a real address
 *  unenterable (PQ-5 — a field that does not apply is absent, not blank). */
export function missingShippingFields(
  shipping: ShippingFields,
): (keyof ShippingFields)[] {
  const required: (keyof ShippingFields)[] = [
    "name",
    "line1",
    "city",
    "postal_code",
    "country",
  ];
  return required.filter((f) => shipping[f].trim() === "");
}

/** May the buyer leave this step? The one place "is the button enabled" is decided. */
export function canAdvance(
  step: CheckoutStep,
  state: { email: string; shipping: ShippingFields; lines: CartLine[]; gift?: GiftState },
): boolean {
  if (step === "email") return isEmailShaped(state.email);
  if (step === "shipping") return missingShippingFields(state.shipping).length === 0;
  // A ticked gift needs its card, while the card is on offer (BACKLOG-0370: it moved here from
  // the address step). Removing the last physical good hides the box and drops the gate with it.
  if (step === "review")
    return (
      state.lines.filter((l) => !l.unavailable).length > 0 &&
      (!giftOffered(state.gift?.offered ?? false, state.lines) || cardReady(state.gift))
    );
  return false;
}

export interface CheckoutBody {
  email: string;
  lines: {
    page_id: string;
    quantity: number;
    variant: { key: string; value: string }[];
  }[];
  shipping?: ShippingFields;
  remember_me: boolean;
  /** Sent only when the buyer typed one; the server normalises and judges it (ecom08). */
  coupon_code?: string;
  /** BACKLOG-0324 — the buyer's note to the shop, sent only when non-blank (`checkout-extras`). */
  note?: string;
  /** BACKLOG-0325 — the card, sent only while "Gift?" is ticked (`checkout-extras`). */
  gift?: { message: string };
  /** BACKLOG-0337 — the consent version the email step showed; absent when it showed none. */
  consent_version?: string;
}

/**
 * The POST body — references and quantities, and NOTHING about money.
 *
 * There is no price in here and there is no field for one in the contract: the server reads
 * `sellable_ext` and computes every amount itself (AC-M3b.08). The cart's own subtotal is
 * display arithmetic that never leaves the browser.
 *
 * An unavailable line is dropped rather than sent — the server would refuse the whole cart
 * for it, and refusing a buyer's entire order because one thing sold out while they typed
 * is the least useful honest answer available.
 */
export function toCheckoutBody(state: {
  lines: CartLine[];
  email: string;
  shipping: ShippingFields | null;
  rememberMe: boolean;
  couponCode?: string;
  note?: string;
  gift?: GiftState;
  emailStep?: EmailStepInfo;
}): CheckoutBody {
  const body: CheckoutBody = {
    email: state.email.trim(),
    lines: state.lines
      .filter((l) => !l.unavailable)
      .map((l) => ({
        page_id: l.page_id,
        quantity: l.qty,
        variant: l.variant.map((v) => ({ key: v.key, value: v.value })),
      })),
    remember_me: state.rememberMe,
  };
  if (state.shipping) body.shipping = { ...state.shipping };
  // A blank field is NOT a code. Sending "" would be judged as an unknown code and refuse
  // the order of a buyer who simply left the box empty.
  const code = (state.couponCode ?? "").trim();
  if (code) body.coupon_code = code;
  const note = noteForBody(state.note);
  if (note) body.note = note;
  // A card rides only an order that ships: the server refuses a gift on anything else.
  const gift = state.shipping ? giftForBody(state.gift) : undefined;
  if (gift) body.gift = gift;
  const consentVersion = consentVersionForBody(state.emailStep);
  if (consentVersion) body.consent_version = consentVersion;
  return body;
}

/**
 * A failure the buyer can act on.
 *
 * Every one of these is a real backend outcome, mapped to a sentence that says what
 * happened and what to do — never a bare code and never a spinner that stops (DOD-5). The
 * unknown case is deliberately honest about being unknown rather than guessing.
 */
export function messageForError(code: string | null, status: number): string {
  if (status === 0)
    return "We could not reach the shop. Check your connection and try again.";
  if (status === 429)
    return "That was a lot of tries at once. Give it a minute, then try again.";
  switch (code) {
    case "SELLABLE_UNAVAILABLE":
      return "Something in your cart just sold out. Remove it and try again.";
    case "SELLABLE_NOT_FOUND":
      return "Something in your cart is no longer for sale. Remove it and try again.";
    case "SHIPPING_REQUIRED":
      return "A shipping address is needed for the physical items in your cart.";
    case "MIXED_CURRENCY":
      return "Those items are priced in different currencies and cannot be bought together.";
    case "EMAIL_LIST_NOT_CONFIGURED":
    case "SHIPPING_NOT_CONFIGURED":
    case "TAX_NOT_CONFIGURED":
      return "This shop is not finished setting up. Nothing was charged. Please try later.";
    case "GIFT_NOT_OFFERED":
      return "This shop isn't offering a gift card on this order.";
    case "CONSENT_VERSION_UNKNOWN": // ecom22, 0574 (400): words this shop does not show, or changed under the page
      return "This shop's checkout terms changed. Reload the page and try again. Nothing was charged.";
    case "COUPON_INVALID":
      // The server's own sentence names the reason (expired, used up, unknown…) and the
      // drawer shows THAT when the failure carried one (`CheckoutFailure.message`, see
      // `submitCheckout`). This is the fallback for a refusal with no sentence attached.
      return "That code could not be applied. Check it, or remove it to continue.";
    default:
      return "We could not complete your order. Nothing was charged.";
  }
}

/**
 * The name to greet a returning buyer by.
 *
 * "Hey, John." — the first name, not the whole line off a shipping label (John's own words,
 * 2026-07-31). We store what the buyer gave us for the parcel; how much of it we say out
 * loud is a presentation choice, and the friendly amount is the first word. A single-word
 * name is returned as it is, and a blank one produces no greeting at all rather than an
 * awkward "Hey, .".
 */
export function greetingFor(storedName: string | null): string | null {
  const first = (storedName ?? "").trim().split(/\s+/)[0];
  return first ? first : null;
}

/**
 * What a failed payment-token request should say.
 *
 * Split from `messageForError` because these are a different conversation: the ORDER is
 * already recorded by the time any of these can happen, so every one of them ends with what
 * that means for the buyer rather than "nothing was charged" alone.
 */
export function messageForPaymentError(
  code: string | null,
  status: number,
): string {
  if (status === 0) {
    return "We could not reach the shop to start payment. Your order is saved. Try again in a moment.";
  }
  switch (code) {
    case "PAYMENTS_NOT_CONFIGURED":
      return "This shop cannot take card payments yet. Your order is recorded and nothing has been charged.";
    case "PAYMENTS_REQUIRE_PUBLIC_HTTPS":
      // A configuration fault, not the buyer's. Said plainly rather than dressed up as a
      // transient error they might retry forever.
      return "Card payment is not available on this address. Your order is recorded and nothing has been charged.";
    case "TRANSACTION_EXPIRED":
      return "That order was held for 30 minutes and has expired. Please add your items again.";
    case "TRANSACTION_NOT_PAYABLE":
      return "That order is no longer awaiting payment.";
    case "PAYMENT_DECLINED":
      // AC-M5.10. The processor's own decline text is NEVER shown: it is written for
      // merchants, reads like an accusation, and often names a reason the bank did not
      // actually give. The buyer gets what happened, what is still true (the order is
      // held), and what to do — in that order, blame-free.
      return "That payment was declined. Your order is still held. Try another card, or check the details and try again.";
    case "PAYMENT_IN_PROGRESS":
      // DOD-3 M-2. Another attempt on this order — most often a second tab — is being charged
      // right now, and the shop refused this one at once rather than queue it. THIS attempt
      // charged nothing, but the other may well have, so "nothing has been charged" would be
      // untrue and "try again" alone would invite the double charge the 409 exists to stop.
      return "A payment for this order is already in progress. Wait a moment and check before paying again, so you are not charged twice.";
    case "PAYMENT_AMOUNT_MISMATCH":
      // The server confirmed a different number than it asked for, so it refused to mark
      // the order paid (AC-M5.02). The buyer must not be told "declined" — their card may
      // well have been charged, and telling them otherwise would send them to their bank
      // with the wrong story.
      return "Something went wrong confirming that payment, so we have not completed the order. Please contact the shop before trying again.";
    default:
      return "We could not start the payment. Your order is recorded and nothing has been charged.";
  }
}

/**
 * Does a failed in-page charge leave the card fields up for another try?
 *
 * A decline does (AC-M5.10): the order is still held and another card is one click away. So
 * does "a payment is already in progress" (DOD-3 M-2): the order is untouched by THIS attempt,
 * and once the other one ends a retry either charges or is told the order is already paid.
 * Everything else is an ending the order cannot come back from.
 */
export function payFailureIsRetryable(
  code: string | null,
  status: number,
): boolean {
  return status === 402 || code === "PAYMENT_IN_PROGRESS";
}

// ── Back from payment is back to the cart (BACKLOG-0369, John 2026-10-05) ────────────────
//
// Placing the order records a transaction and empties the cart; payment follows. "Back" from
// the card form used to open a read-only RECORDED REVIEW (2026-08-03), a fourth look for one
// order that John found half-made: *"that click should just go back to the cart and it should
// look exactly same, dont need additional special state here to maintain."*
//
// So Back hands the cart its lines again (kept aside at record time), returns to the ordinary
// review step with no result, and asks the server to release the hold
// (`POST /transactions/{id}/release`), so placing the order again is a first placement, not a
// second hold competing with the first for the last unit or a one-use coupon.

/**
 * Does the release's answer keep the buyer on the card form?
 *
 * Two answers do: a charge is in flight (409 `PAYMENT_IN_PROGRESS`, from another tab), or the
 * order is already paid (409 `TRANSACTION_NOT_PAYABLE`). Going back to a full cart then would
 * invite a second purchase of the same things. Everything else goes back: a released hold, one
 * that had already lapsed, or a release that never arrived, which lapses by itself within 30
 * minutes and at worst makes a low-stock item refuse with its own honest message.
 */
export function releaseKeepsPayment(code: string | null): boolean {
  return code === "PAYMENT_IN_PROGRESS" || code === "TRANSACTION_NOT_PAYABLE";
}

/** The forward button's label: the review step places the order; every other step continues. */
export function forwardLabelFor(step: CheckoutStep, submitting: boolean): string {
  if (submitting) return "Placing your order…";
  return step === "review" ? "Place order" : "Continue";
}

/**
 * What the buyer reads in the sixty seconds after paying (BACKLOG-0176, John's words final
 * 2026-09-17). Three honest endings, as before — paid / refused / held — written for the
 * BUYER now, not the system: who they are (the first name they typed at checkout, never the
 * recognition token), what happened (the total and the order number, together), and what
 * is already on its way (the receipt, and the list confirmation the checkout mirrors them
 * into — CONSENT-01's double opt-in, which is why "click through" is in the line).
 *
 * Nothing here promises what the system does not do: no shipping date, no "confirmed"
 * before money moved, no "emailed" — the receipt send runs AFTER the pay response (0305), so
 * a refused send would make a past tense false (BACKLOG-0335). What we add says "Sending to",
 * true when shown. A refused ending keeps the gateway's own words and adds the one thing
 * the buyer needs to know: nothing was charged.
 */
// BACKLOG-0180 — there is NO paid line in module code any more. It was Rockstar's sentence
// ("Rockstar science, podcast & live event updates") shipped to every merchant's buyer; it is
// now the merchant's `mod_ecom_config.paid_line`, resolved on the server (a neutral default
// when unset) and carried on the checkout response as `paid_line`. The drawer renders what it
// is given, verbatim, as text.

export interface DoneCopy {
  header: string;
  line1: string;
  /** The paragraphs under line1, in order — each rendered as its own block. John, 2026-09-21:
   *  the ending reads as BLOCKS with air between them, not one run-on sentence with the
   *  address in parentheses. For the paid ending: the merchant's line split on blank lines
   *  (so a merchant can author two paragraphs in the Orders tab box), then "Sending to <email>"
   *  as its own line. Refused and held stay one paragraph each. */
  notes: string[];
}

/** BACKLOG-0335 — our line under the merchant's: present tense, because the send has not run yet. */
export const RECEIPT_SENDING_TO = "Sending to";

/** Split an authored line on blank lines into paragraphs; trims, drops empties. */
function paragraphsOf(text: string): string[] {
  return text
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter((p) => p.length > 0);
}

export function doneCopy(input: {
  paidState: "paid" | "unpaid" | "refused" | string;
  error: string | null;
  totalDisplay: string;
  number: string;
  shippingName: string;
  email: string;
  /** The merchant's paid-ending line, from `CheckoutResult.paid_line` (BACKLOG-0180). */
  paidLine: string;
  /** BACKLOG-0314 — `CheckoutResult.receipt_emailed`; false drops "Sending to", which would be a
   *  claim the site cannot keep. Absent reads as true (an older response). */
  receiptEmailed?: boolean;
  /** BACKLOG-0325 — a gift: `shippingName` is the recipient's, so it never greets the buyer. */
  gift?: boolean;
}): DoneCopy {
  // On a gift the address is the recipient's, so their name never thanks the buyer.
  const first = input.gift ? null : greetingFor(input.shippingName);
  const header = first ? `Thank you, ${first}` : "Thank you";
  const line1 = `Your order is in: ${input.totalDisplay}, order ${input.number}.`;
  let notes: string[];
  if (input.paidState === "paid") {
    notes = paragraphsOf(input.paidLine);
    const email = input.email.trim();
    if (email && input.receiptEmailed !== false) notes.push(`${RECEIPT_SENDING_TO} ${email}`);
    if (input.gift) notes.unshift(CHECKOUT_GIFT_WORDS.done);
  } else if (input.error) {
    notes = [`${input.error} Nothing was charged. Try another card.`];
  } else {
    notes = ["It is held for 30 minutes. Nothing has been charged yet."];
  }
  return { header, line1, notes };
}

// BACKLOG-0183 — the words for a payment that could not START. Not `doneCopy`: "Thank you"
// and "your order is in" are the paid state's words, and an order number here invites a
// support email about an order that will quietly expire (John, 2026-09-21: "if you can't
// reach the shop the order is NOT in and id is meaningless … more like 'Hang on, John'").
export const CARD_FORM_UNAVAILABLE =
  "We couldn't load the card form, so nothing was charged. Try again, and if it keeps happening, let the shop know.";

export interface BlockedCopy {
  header: string;
  line1: string;
  note: string;
  action: string;
}

export function blockedCopy(input: {
  shippingName: string;
  error: string | null;
  gift?: boolean;
}): BlockedCopy {
  const first = input.gift ? null : greetingFor(input.shippingName);
  return {
    header: first ? `Hang on, ${first}` : "Hang on",
    line1: input.error ?? CARD_FORM_UNAVAILABLE,
    note: "Your order is held for 30 minutes. Nothing has been charged.",
    action: "Try again",
  };
}
