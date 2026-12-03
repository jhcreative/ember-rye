// The checkout's extras, DOM half (BACKLOG-0324: the note to the shop; 0325/0370: the gift block).
// Its own file because `cart-checkout.ts` sits near BACKLOG-0233's 800-line cap: that file keeps
// only the call sites. Every rule is in `checkout-extras.ts`, pure and unit-tested.
//
// Typing touches state and the counter only, never a re-render: re-rendering would replace the
// textarea under the buyer's cursor (the same reason the coupon field is built this way).

import { syncNextEnabled } from "./cart-checkout";
import { renderDrawer } from "./cart-drawer";
import { cartState, read, type CheckoutState } from "./cart-shared";
import type { CartLine } from "./cart-store";
import type { StorefrontRead } from "./ecom-api";
import {
  CARD_LINES,
  CARD_MAX,
  cardCounter,
  CHECKOUT_GIFT_WORDS,
  CHECKOUT_NOTE_WORDS,
  consentProblem,
  emailStepFromConfig,
  emailStepNote,
  fitCard,
  giftOffered,
  lineCount,
  NOTE_MAX,
  noteCounter,
} from "./checkout-extras";
import { needsShipping } from "./checkout-flow";

// ── The email step (BACKLOG-0337; Lisa, 2026-12-01) ───────────────────────────────────────────

/** Read the email step's receipt flag and consent once per checkout (`GET /checkout/terms`, which
 *  answers whether or not the shop's card processor is configured: a hosted-form shop has no
 *  in-page key and its `/payments/config` is a 503). A failed read leaves the no-receipt line and
 *  no consent, and the drawer then refuses to send the order (`consentProblem`). */
export async function loadEmailStep(): Promise<void> {
  let ok = false;
  let raw: unknown = null;
  try {
    const res = await fetch("/api/modules/ecom/checkout/terms", {
      headers: { accept: "application/json" },
      credentials: "same-origin",
    });
    ok = res.ok;
    if (ok) raw = await res.json();
  } catch {
    ok = false;
  }
  const checkout = cartState.checkout;
  if (!checkout) return;
  checkout.emailStep = { ...emailStepFromConfig(ok, raw), shownVersion: null };
  if (checkout.step !== "email") return; // never shown, so never claimed
  const why = document.querySelector<HTMLElement>("[data-tlr-email-why]");
  const consent = document.querySelector<HTMLElement>("[data-tlr-email-consent]");
  if (why && consent) fillEmailStep(why, consent, checkout, read());
}

/** The line under the email field and the consent words, filled IN PLACE when the config lands:
 *  a re-render would replace the email box under the buyer's cursor. The consent paragraph keeps
 *  its reserved height while it waits (PQ-12), so the words arrive without moving the button. */
export function appendEmailStep(el: HTMLElement, state: CheckoutState, lines: CartLine[]): void {
  const why = document.createElement("p");
  why.className = "tlr-checkout__note";
  why.dataset.tlrEmailWhy = "";
  const consent = document.createElement("p");
  consent.className = "tlr-checkout__note tlr-checkout__consent";
  consent.dataset.tlrEmailConsent = "";
  el.append(why, consent);
  fillEmailStep(why, consent, state, lines);
}

/** True, with the reason on screen, when the order may not be sent: its consent words were
 *  never shown (`consentProblem`). The POST is never made, so nothing is stored or charged. */
export function refuseUnseenConsent(): boolean {
  const checkout = cartState.checkout;
  const problem = checkout ? consentProblem(checkout.emailStep) : null;
  if (!checkout || !problem) return false;
  checkout.error = problem;
  renderDrawer();
  return true;
}

/** On the review step, the consent words if the buyer has not seen them yet (the config landed
 *  after they left the email step): shown before Place order, so the POST may claim them. */
export function appendUnseenConsent(el: HTMLElement, state: CheckoutState): void {
  const info = state.emailStep;
  if (info.state !== "ready" || !info.consent || info.shownVersion === info.consent.version) return;
  const consent = document.createElement("p");
  consent.className = "tlr-checkout__note tlr-checkout__consent";
  consent.textContent = info.consent.text;
  el.appendChild(consent);
  info.shownVersion = info.consent.version;
}

function fillEmailStep(
  why: HTMLElement,
  consent: HTMLElement,
  state: CheckoutState,
  lines: CartLine[],
): void {
  const info = state.emailStep;
  why.textContent = emailStepNote(needsShipping(lines), info.receiptEmailed);
  if (info.state === "ready" && info.consent) {
    consent.textContent = info.consent.text;
    info.shownVersion = info.consent.version; // what the POST may now claim, and only this
  } else {
    consent.textContent = "";
  }
}

/** The review step's note field: a caption label, a 3-row textarea, and a counter for the last
 *  100 characters drawn out of flow under the field's right edge (PQ-12). The counter sits
 *  outside the <label>, so the field's accessible name stays the label's words alone. */
export function noteField(note: string): HTMLElement {
  const box = document.createElement("div");
  box.className = "tlr-checkout__note-box";
  const wrap = document.createElement("label");
  wrap.className = "tlr-checkout__field";
  const label = document.createElement("span");
  label.className = "tlr-checkout__label";
  label.textContent = CHECKOUT_NOTE_WORDS.label;
  const area = document.createElement("textarea");
  area.className = "tlr-checkout__input tlr-checkout__textarea";
  area.rows = 3;
  area.maxLength = NOTE_MAX;
  area.placeholder = CHECKOUT_NOTE_WORDS.placeholder;
  area.autocomplete = "off";
  area.value = note;
  area.dataset.tlrCheckoutNote = "";
  const counter = document.createElement("span");
  counter.className = "tlr-checkout__counter";
  counter.dataset.tlrCheckoutNoteCounter = "";
  counter.setAttribute("aria-live", "polite");
  const sync = () => {
    const left = noteCounter(area.value);
    counter.textContent = left ?? "";
    counter.hidden = left === null;
  };
  area.addEventListener("input", () => {
    if (cartState.checkout) cartState.checkout.note = area.value;
    sync();
  });
  sync();
  wrap.append(label, area);
  box.append(wrap, counter);
  return box;
}

// ── The gift (BACKLOG-0325; on the cart step since 0370) ───────────────────────────────────

/** Whether this shop offers the gift card, and its placeholder for the card box (the public
 *  `GET /storefront`). Read once per checkout, while the buyer is on the email step. A failed read
 *  offers nothing: the gift is a kindness, never a reason a sale cannot go through. */
export async function loadGiftOffer(): Promise<void> {
  let read: StorefrontRead | null = null;
  try {
    const res = await fetch("/api/modules/ecom/storefront", {
      headers: { accept: "application/json" },
      credentials: "same-origin",
    });
    if (res.ok) read = (await res.json()) as StorefrontRead;
  } catch {
    read = null;
  }
  const offered = read?.gift_offered === true;
  const placeholder = read?.gift_placeholder ?? "";
  const checkout = cartState.checkout;
  if (!checkout) return;
  if (checkout.gift.offered === offered && checkout.gift.placeholder === placeholder) return;
  checkout.gift.offered = offered;
  checkout.gift.placeholder = placeholder;
  if (checkout.step === "review") renderDrawer();
}

/** "Gift?", after the note and the coupon. The whole label is the target (PQ-25). A tick shows or
 *  hides the card, so it re-renders, then gives focus back to the box. */
function giftToggle(on: boolean): HTMLElement {
  const wrap = document.createElement("label");
  wrap.className = "tlr-checkout__gift";
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = on;
  box.dataset.tlrCheckoutGift = "";
  const text = document.createElement("span");
  text.className = "tlr-checkout__label"; // the caption voice of the other two options (Jony)
  text.textContent = CHECKOUT_GIFT_WORDS.toggle;
  box.addEventListener("change", () => {
    const checkout = cartState.checkout;
    if (!checkout) return;
    checkout.gift.on = box.checked;
    renderDrawer();
    document
      .querySelector<HTMLInputElement>("[data-tlr-checkout-gift]")
      ?.focus();
  });
  wrap.append(box, text);
  return wrap;
}

/** The card: a 4-row textarea under "Gift?", required, with the shop's placeholder, its counter
 *  always shown out of flow under the field's right edge (PQ-12). No caption label: "Gift?" just
 *  above names it, and its accessible name is `cardLabel`. Typing touches state, the counter and
 *  Next only: a re-render would replace the textarea under the buyer's cursor. */
function cardField(message: string, placeholder: string): HTMLElement {
  const box = document.createElement("div");
  box.className = "tlr-checkout__note-box tlr-checkout__gift-card";
  const area = document.createElement("textarea");
  area.className =
    "tlr-checkout__input tlr-checkout__textarea tlr-checkout__card";
  area.rows = 4;
  area.maxLength = CARD_MAX;
  area.required = true;
  area.placeholder = placeholder;
  area.setAttribute("aria-label", CHECKOUT_GIFT_WORDS.cardLabel);
  area.autocomplete = "off";
  area.value = message;
  area.dataset.tlrCheckoutCard = "";
  const counter = document.createElement("span");
  counter.className = "tlr-checkout__counter";
  counter.dataset.tlrCheckoutCardCounter = "";
  counter.setAttribute("aria-live", "polite");
  counter.textContent = cardCounter(message);
  // A seventh line is refused at the key, so a break typed mid-card never pushes a line off the
  // end; a paste is held to the card's size by `fitCard`.
  area.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && lineCount(area.value) >= CARD_LINES) {
      event.preventDefault();
    }
  });
  area.addEventListener("input", () => {
    const fitted = fitCard(area.value);
    if (fitted !== area.value) area.value = fitted;
    if (cartState.checkout) cartState.checkout.gift.message = area.value;
    counter.textContent = cardCounter(area.value);
    syncNextEnabled();
  });
  box.append(area, counter);
  return box;
}

/** The cart step's third option: "Gift?" (only when offered and something ships), then the card
 *  while it is ticked. */
export function appendGift(el: HTMLElement, state: CheckoutState, lines: CartLine[]): void {
  if (!giftOffered(state.gift.offered, lines)) return;
  el.appendChild(giftToggle(state.gift.on));
  if (state.gift.on) el.appendChild(cardField(state.gift.message, state.gift.placeholder));
}
