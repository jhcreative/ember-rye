// Checkout — starting it, the order's arithmetic, the review and details steps, and submitting it.
// Part of the cart's DOM half, split out of cart-enhance.ts (BACKLOG-0233) — read THE ENHANCER
// TRAP note at the top of that file before changing anything here.

import { sendEvent } from "../../lib/pageview-beacon";
import { appendOrderSummary } from "./order-summary";
import { type CartLine, subtotalCents } from "./cart-store";
import {
  CONSENT_PURPOSE_ECOM_RECOGNITION,
  mayStoreNonEssential,
  registerConsentNeed,
} from "../../lib/consent";
import { type CheckoutResult, getRecognition, postCheckout, postRelease } from "./ecom-api";
import {
  blockedCopy,
  canAdvance,
  doneCopy,
  EMPTY_SHIPPING,
  forwardLabelFor,
  previousStep,
  releaseKeepsPayment,
  greetingFor,
  messageForError,
  messageForPaymentError,
  missingShippingFields,
  needsShipping,
  type ShippingFields,
  toCheckoutBody,
} from "./checkout-flow";
import { centsToDisplay } from "./money";
// prettier-ignore
import { appendEmailStep, appendGift, appendUnseenConsent, loadEmailStep, loadGiftOffer, noteField, refuseUnseenConsent } from "./cart-checkout-extras";
import {
  messageForFieldError,
  SHIPPING_LABELS,
  sentGift,
  startExtras,
} from "./checkout-extras";
import { MOUNTED_NOTE, MOUNTING_NOTE, testModeNotice } from "./payment-mount";
import { syncButton } from "./cart-button";
import {
  drawerBody,
  drawerEl,
  drawerHead,
  lineRow,
  renderDrawer,
} from "./cart-drawer";
import {
  bindPaymentListener,
  buildPaymentMount,
  PAYMENT_FRAME_ID,
  releasePaymentMount,
  startPayment,
} from "./cart-payment";
import {
  BUTTON_ID,
  cartState,
  type CheckoutState,
  DEFAULT_CURRENCY,
  DRAWER_ID,
  read,
  write,
} from "./cart-shared";

/** The cart as it was the moment an order was RECORDED — handed back if payment cannot start, or
 *  when the buyer steps back from the card form (BACKLOG-0369). Only checkout reads or writes it,
 *  so it lives here, as the plain `let` it always was. `recordedFor` names the transaction it
 *  belongs to, so a late answer about an older order never hands back a newer order's lines. */
let recordedCart: CartLine[] = [];
let recordedFor = "";

/** Hand the recorded lines back to the cart, once, if they belong to this transaction. */
function restoreRecordedCart(transactionId: string): void {
  if (recordedFor !== transactionId || recordedCart.length === 0) return;
  write(recordedCart);
  recordedCart = [];
  recordedFor = "";
  syncButton();
}

/**
 * Back from payment: the cart's own review step, exactly as it was (BACKLOG-0369).
 *
 * The ONE way out of the card form — Back, the hosted form's Cancel, and Keep shopping on the
 * blocked step all come through here (the cold review's B1 and S4: two of them had kept their
 * own copies and one rendered an empty cart).
 *
 * `release` lets go of the hold first, so placing the order again is a first placement. It is
 * false while the processor's HOSTED form is on screen: there the charge runs inside their frame,
 * with no `charging` flag and no row lock of ours, so a release could put stock back on sale under
 * a payment that then settles (the cold review's S3). That hold lapses on its own in 30 minutes.
 *
 * Only a charge in flight or an order already paid keeps the buyer on the card form
 * (`releaseKeepsPayment`), and they are told which, truthfully (S1). While the release is in
 * flight, Back and Pay wait and a late card token is dropped; after it, nothing is changed unless
 * the drawer still shows THIS order and no charge started (S2). Returns whether it went back.
 */
export async function backToCart(opts: { release: boolean }): Promise<boolean> {
  const checkout = cartState.checkout;
  if (!checkout?.result || checkout.charging || checkout.releasing) return false;
  const id = checkout.result.transaction_id;
  if (opts.release) {
    checkout.releasing = true;
    const released = await postRelease(id);
    checkout.releasing = false;
    if (!released.ok && releaseKeepsPayment(released.code)) {
      if (cartState.checkout === checkout) {
        checkout.error = messageForPaymentError(released.code, released.status);
        renderDrawer();
      }
      return false;
    }
    // The drawer was closed while the hold was let go: the lines still go back in the cart, or
    // the buyer would have lost both the hold and what they chose.
    if (cartState.checkout !== checkout || checkout.result?.transaction_id !== id || checkout.charging) {
      if (cartState.checkout !== checkout) restoreRecordedCart(id);
      return false;
    }
  }
  restoreRecordedCart(id);
  Object.assign(checkout, {
    step: "review",
    result: null,
    paymentToken: null,
    paymentConfig: null,
    error: null,
  });
  return true;
}

// ── Checkout (ECOM-FRESH-M3b) ────────────────────────────────────────────────────────────
//
// The flow John specified (2026-07-31): email first, then a greeting for a returning buyer,
// then an address ONLY if something is being shipped, then a review. It runs INSIDE the
// drawer rather than on a route of its own, because a module cannot contribute a route —
// its surfaces are its pillar page, the `pageBody` seam and this enhancer — and a checkout
// that lives where the cart already is costs the buyer no navigation.
//
// Every decision this flow makes (which steps, what is missing, what the POST carries) is in
// `checkout-flow.ts`, pure and unit-tested. What is left here is DOM.

export function startCheckout(): void {
  // BACKLOG-0283b: "went to checkout" for Shop analytics (ADR-0107).
  sendEvent("ecom.checkout_start");
  // A fresh flow must not inherit the previous one's mounted card fields — they were bound
  // to a transaction that is finished. Dropping the node here is what makes the mount
  // rebuild for the next order rather than silently reuse a stale widget.
  releasePaymentMount();
  cartState.checkout = {
    step: "email",
    email: "",
    shipping: { ...EMPTY_SHIPPING },
    greetingName: null,
    submitting: false,
    error: null,
    result: null,
    paymentToken: null,
    paymentConfig: null,
    charging: false,
    notice: null,
    paidState: null,
    couponCode: "",
    ...startExtras(),
  };
  // Declare the need the moment a buyer is actually in a position to be remembered — which
  // is what makes the consent bar appear here and NOT on a brochure page (CONSENT-01 rule 3).
  // Asking in context beats a bar that greets every visitor before anything wants storage.
  registerConsentNeed(CONSENT_PURPOSE_ECOM_RECOGNITION);
  bindPaymentListener();
  renderDrawer();

  void loadGiftOffer(); // BACKLOG-0325: does this shop offer the gift card?
  void loadEmailStep(); // BACKLOG-0337: the receipt line and the consent words
  // Recognition is a convenience layered on afterwards: the form is usable immediately and
  // simply fills in if this device turns out to be known. It takes no parameters — the token
  // is a cookie the browser attaches itself, so nothing here is keyed to a typed address.
  void getRecognition().then((known) => {
    if (!known || !cartState.checkout || cartState.checkout.step === "done")
      return;
    cartState.checkout.greetingName = greetingFor(known.greeting_name);
    if (known.shipping) {
      cartState.checkout.shipping = {
        name: known.shipping.name,
        line1: known.shipping.line1,
        line2: known.shipping.line2 ?? "",
        city: known.shipping.city,
        region: known.shipping.region ?? "",
        postal_code: known.shipping.postal_code,
        country: known.shipping.country,
      };
    }
    renderDrawer();
  });
}

function field(
  label: string,
  name: keyof ShippingFields,
  value: string,
  required: boolean,
): HTMLElement {
  const wrap = document.createElement("label");
  wrap.className = "tlr-checkout__field";
  const text = document.createElement("span");
  text.className = "tlr-checkout__label";
  // No "(optional)" and no asterisks (BACKLOG-0370, John: "strip 'optional' text from labels"):
  // Continue stays disabled until the required fields are filled (FORMS-02), and a screen reader
  // still hears which they are.
  text.textContent = label;
  const input = document.createElement("input");
  input.type = "text";
  input.className = "tlr-checkout__input";
  input.value = value;
  input.dataset.tlrCheckoutField = name;
  if (required) input.setAttribute("aria-required", "true");
  input.setAttribute("autocomplete", SHIPPING_AUTOCOMPLETE[name]);
  wrap.append(text, input);
  return wrap;
}

// Real autocomplete tokens, so a browser can fill a known address in one gesture. A buyer
// who declined our cookie still gets their OWN browser's help — the recognition token is a
// convenience we offer, never a replacement for the platform's.
const SHIPPING_AUTOCOMPLETE: Record<keyof ShippingFields, string> = {
  name: "shipping name",
  line1: "shipping address-line1",
  line2: "shipping address-line2",
  city: "shipping address-level2",
  region: "shipping address-level1",
  postal_code: "shipping postal-code",
  country: "shipping country-name",
};

function actionRow(state: CheckoutState, lines: CartLine[]): HTMLElement {
  const row = document.createElement("div");
  row.className = "tlr-checkout__actions";

  const back = previousStep(state.step, lines);
  if (back) {
    const backBtn = document.createElement("button");
    backBtn.type = "button";
    backBtn.className = "tlr-checkout__back";
    backBtn.dataset.tlrCheckoutBack = "";
    backBtn.textContent = "Back";
    row.appendChild(backBtn);
  }

  const next = document.createElement("button");
  next.type = "button";
  next.className = "tlr-cart-cta";
  next.dataset.tlrCheckoutNext = "";
  // Disabled until the step is genuinely satisfiable — the FORMS-02 rule, and the honest
  // one: a button that is enabled and then rejects you taught you nothing.
  next.disabled =
    state.submitting ||
    !canAdvance(state.step, {
      email: state.email,
      shipping: state.shipping,
      lines,
      gift: state.gift,
    });
  next.textContent = forwardLabelFor(state.step, state.submitting);
  row.appendChild(next);
  return row;
}

/**
 * The order's arithmetic — Subtotal, Shipping, Tax, Total — from the SERVER's own numbers.
 *
 * ONE RENDERER FOR EVERY SCREEN THAT SHOWS IT (John, 2026-08-04). It began on the recorded-order
 * view only, which meant the PAYMENT step — the one screen where a buyer is about to hand over a
 * card — showed no breakdown at all: a Pay button carrying a single figure, with the tax that
 * made up part of it visible only by going BACK a step. A buyer must be able to see what they
 * are about to be charged, and what it is made of, at the moment they are asked to pay.
 *
 * Two screens rendering the same arithmetic from two copies of this loop is how one of them
 * quietly stops listing tax. There is one copy.
 *
 * TAX APPEARS ONLY WHEN THERE IS TAX. `tax_display` is null unless the server actually charged
 * some, and a "$0.00" tax row would read as "no tax is due here" — a claim about this buyer's
 * tax position the shop has not earned the right to make, and often simply false (it may not
 * collect in that state at all). No row is the honest rendering of no tax.
 */
/** The arithmetic rows of the drawer's foot, in the order the buyer reads them. Pure, and
 *  exported for the unit test — the DOM half below only paints what this returns. */
export function totalsRows(result: CheckoutResult): [string, string][] {
  const rows: [string, string][] = [["Subtotal", result.subtotal_display]];
  // A DISCOUNT ROW ONLY WHEN A CODE TOOK SOMETHING OFF (ecom08) — `discount_display` is null
  // otherwise, for the same reason `tax_display` is: a "−$0.00" row is noise that reads as
  // a claim. The code is named on the row so the buyer sees which one applied.
  if (result.discount_display) {
    rows.push([
      result.coupon_code ? `Discount (${result.coupon_code})` : "Discount",
      `−${result.discount_display}`,
    ]);
  }
  // "Free" rather than "$0.00" when shipping was waived, and WHY (BACKLOG-0197): the shop's
  // free-over line or the buyer's code — the zero has a reason the buyer can name. Shipping
  // that was never charged (nothing physical) still reads as the server's "$0.00", which is
  // the honest arithmetic for a service-only order.
  rows.push([
    "Shipping",
    result.shipping_waived
      ? result.shipping_waived_reason === "coupon" && result.coupon_code
        ? `Free (${result.coupon_code})`
        : "Free"
      : result.shipping_display,
  ]);
  if (result.tax_display) rows.push(["Tax", result.tax_display]);
  rows.push(["Total", result.total_display]);

  return rows;
}

function appendTotals(el: HTMLElement, result: CheckoutResult): void {
  const rows = totalsRows(result);
  for (const [label, value] of rows) {
    const foot = document.createElement("div");
    foot.className = "tlr-cart-drawer__foot";
    const name = document.createElement("span");
    name.className = "tlr-cart-drawer__foot-label";
    name.textContent = label;
    const amount = document.createElement("strong");
    // Every amount takes the money treatment, not just the Total — a column of numbers a
    // buyer is meant to read as arithmetic must be set the same way.
    amount.className = "tlr-cart-drawer__subtotal";
    amount.textContent = value;
    foot.append(name, amount);
    el.appendChild(foot);
  }
}

export function renderCheckout(
  root: HTMLElement,
  state: CheckoutState,
  lines: CartLine[],
): void {
  root.appendChild(
    drawerHead(
      state.step === "done" && state.result
        ? doneCopy({
            paidState: state.paidState ?? "unpaid",
            error: state.error,
            totalDisplay: state.result.total_display,
            number: state.result.number,
            shippingName: state.shipping.name,
            email: state.email,
            paidLine: state.result.paid_line,
            receiptEmailed: state.result.receipt_emailed,
            gift: sentGift(state.result),
          }).header
        : state.step === "blocked"
          ? blockedCopy({
              shippingName: state.shipping.name,
              error: state.error,
              gift: sentGift(state.result),
            }).header
          : "Checkout",
      "Close checkout",
    ),
  );
  // `el` IS the body from here — see `drawerBody`. Everything below appends into the padded
  // region, leaving the header band flush to the panel's edges.
  const el = drawerBody();
  root.appendChild(el);

  if (state.step === "payment") {
    // WHAT THEY ARE ABOUT TO BE CHARGED, ABOVE THE CARD FORM (John, 2026-08-04). This step used
    // to render the card mount and nothing else, so the only figure on screen was the one baked
    // into the Pay button's label — no subtotal, no shipping, and no tax line. A buyer could
    // reach the card without ever having been shown the tax they were about to pay, which is
    // the wrong side of "no surprises at the last step".
    if (state.result) appendTotals(el, state.result);

    const note = document.createElement("p");
    note.className = "tlr-checkout__note";
    note.textContent =
      state.paymentToken || state.paymentConfig ? MOUNTED_NOTE : MOUNTING_NOTE;
    el.appendChild(note);

    // A decline keeps the buyer here with the fields still up (AC-M5.10), so the message
    // has to render on THIS step and not only on `done`.
    if (state.error) {
      const err = document.createElement("p");
      err.className = "tlr-checkout__error";
      err.setAttribute("role", "alert");
      err.textContent = state.error;
      el.appendChild(err);
    }

    if (state.paymentConfig) {
      // TEST MODE, NAMED (testModeNotice). Above the fields, in the SAME render pass as them
      // (both wait on the config), so it never arrives late and moves nothing on its own.
      const testNotice = testModeNotice(state.paymentConfig);
      if (testNotice) {
        const test = document.createElement("p");
        test.className = "tlr-checkout__testmode";
        test.dataset.tlrTestMode = "";
        test.textContent = testNotice;
        el.appendChild(test);
      }

      // Built once, then MOVED here on every subsequent render. Rebuilding it would strip
      // the processor's binding off the launcher and leave a button that does nothing —
      // silently, which is the expensive kind (see the mount block above).
      cartState.paymentMountEl ??= buildPaymentMount(state.paymentConfig);
      el.appendChild(cartState.paymentMountEl);

      if (state.charging) {
        const busy = document.createElement("p");
        busy.className = "tlr-checkout__note";
        busy.setAttribute("role", "status");
        busy.textContent = "Taking payment…";
        el.appendChild(busy);
      }
    }

    if (state.paymentToken) {
      const frame = document.createElement("iframe");
      frame.id = PAYMENT_FRAME_ID;
      frame.name = PAYMENT_FRAME_ID;
      frame.className = "tlr-checkout__frame";
      frame.title = "Secure card payment";
      // No `src`: the token is POSTed into this frame by `submitTokenToFrame` immediately
      // after it is in the document. A src here would load the page twice.
      el.appendChild(frame);
    }

    const back = document.createElement("button");
    back.type = "button";
    back.className = "tlr-checkout__back";
    back.dataset.tlrCheckoutBack = "";
    back.textContent = "Back to your cart"; // it is the cart now (0369; cold review N4)
    el.appendChild(back);
    return;
  }

  if (state.step === "blocked") {
    // PAYMENT COULD NOT START (BACKLOG-0183). No "your order is in", no order number: the
    // error first, what is still true, and the one act that fixes it — the retry — beside
    // the quiet way out.
    const copy = blockedCopy({
      shippingName: state.shipping.name,
      error: state.error,
      gift: sentGift(state.result),
    });
    const blocked = document.createElement("div");
    blocked.className = "tlr-checkout__done";
    blocked.dataset.tlrCheckoutBlocked = "";
    const line1 = document.createElement("p");
    line1.setAttribute("role", "alert");
    line1.textContent = copy.line1;
    const note = document.createElement("p");
    note.className = "tlr-checkout__note";
    note.textContent = copy.note;
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "tlr-cart-cta";
    retry.dataset.tlrCheckoutRetry = "";
    retry.textContent = copy.action;
    retry.addEventListener("click", () => {
      if (!cartState.checkout) return;
      cartState.checkout.error = null;
      cartState.checkout.step = "payment";
      renderDrawer();
      void startPayment();
    });
    const keep = document.createElement("button");
    keep.type = "button";
    keep.className = "tlr-checkout__back";
    keep.textContent = "Keep shopping";
    keep.addEventListener("click", () => {
      // Leaving a payment that never started hands the cart BACK (Cesar's cold review #3):
      // the order is recorded but the buyer was shown no number for it, and the cart was
      // emptied the moment it was recorded. It also lets go of the hold (0369's cold review,
      // S4), the same way Back does, so their own hold never refuses them on the next try.
      void backToCart({ release: true }).finally(() => closeDrawer());
    });
    blocked.append(line1, note, retry, keep);
    el.appendChild(blocked);
    return;
  }

  if (state.step === "done" && state.result) {
    // THE HONEST CONFIRMATION. The transaction is real and it is UNPAID — payment is M4 —
    // so this says exactly that. "Order confirmed" here would be the fake status PQ-5
    // forbids, and it would be the expensive kind: the buyer would stop expecting to pay.
    const done = document.createElement("div");
    done.className = "tlr-checkout__done";
    // THREE HONEST ENDINGS, and the difference matters to the buyer more than to us:
    // paid, refused, or recorded-but-unpaid. Only the SERVER's state is trusted here —
    // `paidState` is what our own confirm endpoint said, never what the iframe claimed.
    // The words are `doneCopy`'s (BACKLOG-0176 — written for the buyer, John's line on
    // the paid ending); the order number stays a copyable line because it is what the
    // buyer quotes on the phone.
    const copy = doneCopy({
      paidState: state.paidState ?? "unpaid",
      error: state.error,
      totalDisplay: state.result.total_display,
      number: state.result.number,
      shippingName: state.shipping.name,
      email: state.email,
      paidLine: state.result.paid_line,
      receiptEmailed: state.result.receipt_emailed,
      gift: sentGift(state.result),
    });
    const line1 = document.createElement("p");
    line1.textContent = copy.line1;
    // One <p> per note — the merchant's paragraphs and the "Sending to" line each get their
    // own block and the stylesheet's paragraph air; a single textContent would fold them.
    const notes = copy.notes.map((text) => {
      const note = document.createElement("p");
      note.className = "tlr-checkout__note";
      note.textContent = text;
      return note;
    });
    const ref = document.createElement("p");
    ref.className = "tlr-checkout__note";
    ref.textContent = `Order number ${state.result.number}`;
    // The one act the ending offers (AC-0176.4): back to the page. The drawer also closes
    // on its own when the page is left, as it always did.
    const keep = document.createElement("button");
    keep.type = "button";
    keep.className = "tlr-checkout__back"; // the drawer's existing quiet secondary control
    keep.textContent = "Keep shopping";
    keep.addEventListener("click", () => closeDrawer());
    done.append(line1, ...notes, ref, keep);
    el.appendChild(done);
    return;
  }

  if (state.greetingName) {
    // "Hey, John." — from the TOKEN, never from what was typed into the field above.
    const greeting = document.createElement("p");
    greeting.className = "tlr-checkout__greeting";
    greeting.textContent = `Hey, ${state.greetingName}.`;
    el.appendChild(greeting);
  }

  if (state.error) {
    const error = document.createElement("p");
    error.className = "tlr-checkout__error";
    error.setAttribute("role", "alert");
    error.textContent = state.error;
    el.appendChild(error);
  }

  // A NOTICE is not a failure: nothing went wrong, there is simply something the buyer needs
  // to know. `role="status"` rather than `alert`, and the quiet note voice rather than the
  // red error box — dressing this as an error would imply a fault that is not theirs and did
  // not occur.
  if (state.notice) {
    const notice = document.createElement("p");
    notice.className = "tlr-checkout__note";
    notice.setAttribute("role", "status");
    notice.textContent = state.notice;
    el.appendChild(notice);
  }

  if (state.step === "email") {
    appendOrderSummary(el, lines); // BACKLOG-0561 (C1): what is being bought, above the address
    const wrap = document.createElement("label");
    wrap.className = "tlr-checkout__field";
    const text = document.createElement("span");
    text.className = "tlr-checkout__label";
    text.textContent = "Email";
    const input = document.createElement("input");
    input.type = "email";
    input.className = "tlr-checkout__input";
    input.value = state.email;
    input.dataset.tlrCheckoutEmail = "";
    input.autocomplete = "email";
    input.inputMode = "email";
    wrap.append(text, input);
    el.appendChild(wrap);

    // Why it is asked for, and the consent it carries (BP-4; BACKLOG-0337): cart-checkout-extras.
    appendEmailStep(el, state, lines);
  }

  if (state.step === "shipping") {
    const fields = document.createElement("div");
    fields.className = "tlr-checkout__fields";
    const required = new Set(missingShippingFields({ ...EMPTY_SHIPPING }));
    for (const name of [
      "name",
      "line1",
      "line2",
      "city",
      "region",
      "postal_code",
      "country",
    ] as (keyof ShippingFields)[]) {
      fields.appendChild(
        field(SHIPPING_LABELS[name], name, state.shipping[name], required.has(name)),
      );
    }
    el.appendChild(fields);
  }

  if (state.step === "review") {
    const list = document.createElement("ul");
    list.className = "tlr-cart-drawer__lines";
    for (const line of lines) list.appendChild(lineRow(line));
    el.appendChild(list);
    el.appendChild(noteField(state.note));

    // THE COUPON FIELD (ecom08). One plain input, no "Apply" round-trip: the code is judged
    // by the same POST that records the order, so the buyer sees the discount on the
    // server's own numbers on the next screen, or a named refusal on this one. Typing
    // touches state only — see `syncNextEnabled` for why the node is never re-rendered
    // per keystroke.
    // The form's own convention (John, 2026-09-08 — it was a bare <input> under a sentence):
    // a caption label + `.tlr-checkout__input`, the same pair every other field in this
    // drawer is drawn with, sized to a code (16 characters) rather than to the panel.
    const couponWrap = document.createElement("label");
    couponWrap.className = "tlr-checkout__field tlr-checkout__field--coupon";
    const couponLabel = document.createElement("span");
    couponLabel.className = "tlr-checkout__label";
    couponLabel.textContent = "Coupon code";
    const coupon = document.createElement("input");
    coupon.id = "tlr-checkout-coupon";
    coupon.className = "tlr-checkout__input";
    coupon.type = "text";
    coupon.style.setProperty("--tlr-chars", "16");
    coupon.autocomplete = "off";
    coupon.autocapitalize = "characters";
    coupon.value = state.couponCode;
    coupon.addEventListener("input", () => {
      if (cartState.checkout) cartState.checkout.couponCode = coupon.value;
    });
    couponWrap.append(couponLabel, coupon);
    el.appendChild(couponWrap);
    appendGift(el, state, lines); // the third option, BACKLOG-0370
    appendUnseenConsent(el, state); // BACKLOG-0337: words that landed after the email step

    const foot = document.createElement("div");
    foot.className = "tlr-cart-drawer__foot";
    const label = document.createElement("span");
    label.className = "tlr-cart-drawer__foot-label";
    label.textContent = "Subtotal";
    const amount = document.createElement("strong");
    amount.className = "tlr-cart-drawer__subtotal";
    amount.textContent = centsToDisplay(subtotalCents(lines), DEFAULT_CURRENCY);
    foot.append(label, amount);
    el.appendChild(foot);

    const note = document.createElement("p");
    note.className = "tlr-checkout__note";
    // The subtotal above is the CART's arithmetic and neither shipping nor tax is in it.
    // Rather than guess a total the server has not confirmed, we say the server decides —
    // which is true (AC-M3b.08) and stops the review screen from showing a number that
    // changes. Tax is named here because it is the other thing that moves once the address
    // is known, and a buyer who is told only about shipping is being told half of it.
    // The invoice line is John's (BACKLOG-0370) and true of every Tailor shop: no packing slip
    // is printed, so nothing in the box is an invoice unless the buyer asks.
    note.textContent =
      "Shipping, any tax and the final total are confirmed by the shop when you place the order. " +
      "We do not ship invoices with orders. Add a note if you want an invoice emailed to you.";
    el.appendChild(note);
  }

  el.appendChild(actionRow(state, lines));
}

/**
 * Update ONLY the Continue button's enabled state.
 *
 * Re-rendering the whole drawer on every keystroke would replace the input the buyer is
 * typing into and throw their cursor to the end of the field — the classic controlled-input
 * defect, and worse here because the node genuinely is destroyed. So typing touches one
 * attribute on one button and nothing else.
 */
export function syncNextEnabled(): void {
  if (!cartState.checkout) return;
  const next = document.querySelector<HTMLButtonElement>(
    "[data-tlr-checkout-next]",
  );
  if (!next) return;
  next.disabled =
    cartState.checkout.submitting ||
    !canAdvance(cartState.checkout.step, {
      email: cartState.checkout.email,
      shipping: cartState.checkout.shipping,
      lines: read(),
      gift: cartState.checkout.gift,
    });
}

export async function submitCheckout(): Promise<void> {
  if (!cartState.checkout || refuseUnseenConsent()) return; // BACKLOG-0337: no unseen consent
  const lines = read();
  cartState.checkout.submitting = true;
  cartState.checkout.error = null;
  renderDrawer();

  const outcome = await postCheckout(
    toCheckoutBody({
      lines,
      email: cartState.checkout.email,
      shipping: needsShipping(lines) ? cartState.checkout.shipping : null,
      // The consent answer, read at the moment of submitting. `false` unless the visitor
      // actively said yes — the server writes no token without it (AC-M3b.06).
      rememberMe: mayStoreNonEssential(),
      couponCode: cartState.checkout.couponCode,
      note: cartState.checkout.note,
      gift: cartState.checkout.gift,
      emailStep: cartState.checkout.emailStep,
    }),
  );

  if (!cartState.checkout) return; // the drawer was closed mid-flight
  cartState.checkout.submitting = false;

  if (outcome.ok) {
    cartState.checkout.result = outcome;
    // A FREE ORDER (Cesar's review, 2026-09-08): a code that took the whole order off leaves
    // nothing to charge, and the server settled it at checkout — `state` is already `paid`.
    // There is no card to ask for; go straight to done with the server's own state.
    if (outcome.state === "paid") {
      cartState.checkout.paidState = "paid";
      cartState.checkout.step = "done";
      write([]);
      syncButton();
      renderDrawer();
      return;
    }
    // The order is RECORDED. Payment is the next step, and `startPayment` decides whether
    // this shop can actually take a card — a shop that cannot lands on `done` with the
    // honest unpaid wording rather than an error, because the order really did succeed.
    cartState.checkout.step = "payment";
    // The cart empties only on a RECORDED order. A failed submit leaves it exactly as it
    // was, so a buyer who hit a sold-out line still has everything else they chose. The
    // lines are kept aside so a payment that could not START can hand them back (below).
    recordedCart = read();
    recordedFor = outcome.transaction_id;
    write([]);
    syncButton();
    renderDrawer();
    void startPayment();
    return;
  } else {
    // A refused coupon carries its reason from the server (expired, used up, unknown…), and
    // a refused field names itself (0331); the generic mapping is the fallback only.
    cartState.checkout.error =
      outcome.code === "COUPON_INVALID" && outcome.message
        ? outcome.message
        : (messageForFieldError(
            outcome.fieldErrors,
            cartState.checkout.gift.on,
          ) ?? messageForError(outcome.code, outcome.status));
  }
  renderDrawer();
}

export function openDrawer(): void {
  renderDrawer();
  const el = drawerEl();
  el.hidden = false;
  document.body.classList.add("tlr-cart-open");
  // Focus the drawer itself, not its first control: the same rule the nav panel landed on
  // (2026-07-30) — the first Tab then reaches the close button with its ring intact, rather
  // than the panel opening with a focus ring already drawn on a control nobody chose.
  el.tabIndex = -1;
  el.focus({ preventScroll: true });
}

export function closeDrawer(): void {
  // Leaving the drawer abandons an unfinished checkout — the typed email and address are
  // dropped rather than kept in memory for a later reopen. Nothing was recorded, so there
  // is nothing to preserve, and holding a stranger's address in a closed panel is exactly
  // the kind of quiet retention this story exists to avoid.
  //
  // THE CARD FIELDS GO WITH IT, and until this line they did not (Orly, 2026-08-02).
  // `checkout` was dropped but `paymentMountEl` kept its node alive at module scope — a
  // detached element still holding a card number, expiry and CVV, for the whole life of the
  // page, after the buyer had deliberately closed the checkout. Nothing transmitted it; it
  // simply sat there, readable by anything that later ran on the page. That is precisely the
  // retention the paragraph above forbids, applied to the one field where it matters most.
  releasePaymentMount();
  cartState.checkout = null;
  const el = document.getElementById(DRAWER_ID);
  if (!el) return;
  el.hidden = true;
  document.body.classList.remove("tlr-cart-open");
  // Focus goes back to the cart button (PQ-6: the keyboard user's way back), but WITHOUT the
  // scroll a plain `focus()` brings: the button sits in the header, so a reader halfway down a
  // product page was thrown back to the top on every close (BACKLOG-0385, DEMO-03 F-15). The
  // drawer is fixed and never locks the page, so where the reader is when it closes is where
  // they meant to be.
  document.getElementById(BUTTON_ID)?.focus({ preventScroll: true });
}

export function isOpen(): boolean {
  const el = document.getElementById(DRAWER_ID);
  return !!el && !el.hidden;
}
