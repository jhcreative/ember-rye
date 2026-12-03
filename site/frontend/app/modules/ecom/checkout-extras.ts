// The checkout's extras, pure (BACKLOG-0324: the buyer's note; 0325 the gift card, on the cart
// step since 0370).
//
// Split from the drawer's DOM for the same reason `checkout-flow.ts` is: `frontend-react` has no
// jsdom, so a rule left in DOM code is testable only through Docker. The DOM half is
// `cart-checkout-extras.ts`; the server (`order_extras.clean_buyer_text`) is the authority on
// what is stored, and this file only decides what the drawer shows and sends.
//
// THE NOTE LIVES IN THE CHECKOUT'S MEMORY, like the address: it is never written to the cart's
// localStorage, so a note about a health question does not outlive the tab.

import type { CartLine } from "./cart-store";
import { needsShipping, type ShippingFields } from "./checkout-flow";

/** Every word the buyer reads about the note, in one place (copy: Lisa, BP-4; Jony §3). */
export const CHECKOUT_NOTE_WORDS = {
  label: "Note to the shop", // no "(optional)" on any checkout label (BACKLOG-0370)
  placeholder: "Anything we should know?",
  left: (n: number) => `${n} left`,
} as const;

/** The server's cap (`order_schemas.BUYER_NOTE_MAX`), the same as the owner's own order note. */
export const NOTE_MAX = 500;
/** The counter appears for the last 100 characters, never before. */
const COUNTER_FROM = NOTE_MAX - 100;

/** The note's, the gift's and the email step's share of a fresh checkout's state. New objects
 *  every time. */
export function startExtras(): { note: string; gift: GiftState; emailStep: EmailStepInfo } {
  return {
    note: "",
    gift: { offered: false, on: false, message: "", placeholder: "" },
    emailStep: { state: "loading", receiptEmailed: null, consent: null, shownVersion: null },
  };
}

// ── The email step: its helper line and the checkout consent (BACKLOG-0337, Lisa 2026-12-01) ──
//
// Both come from the public `GET /checkout/terms`: `receipt_emailed` (does this shop email the
// buyer a receipt?) and `consent` {version, text}, the words the server stores with the
// buyer's sign-up. The page shows those words verbatim under the email field and sends back the
// version it SHOWED. A config that fails, or arrives after the buyer has left the email step,
// shows nothing and sends no version: the record can only ever hold words the buyer saw.

export interface EmailStepInfo {
  state: "loading" | "ready" | "failed";
  /** null while loading or when the config failed: the page then promises no receipt. */
  receiptEmailed: boolean | null;
  consent: { version: string; text: string } | null;
  /** The version actually rendered on the email step, set by the DOM half; null until then. */
  shownVersion: string | null;
}

/** The parts of `GET /checkout/terms` the email step reads, validated; anything else fails. */
export function emailStepFromConfig(ok: boolean, raw: unknown): Omit<EmailStepInfo, "shownVersion"> {
  if (!ok || typeof raw !== "object" || raw === null) {
    return { state: "failed", receiptEmailed: null, consent: null };
  }
  const r = raw as { receipt_emailed?: unknown; consent?: unknown };
  const c = r.consent as { version?: unknown; text?: unknown } | null | undefined;
  const consent =
    c && typeof c.version === "string" && c.version && typeof c.text === "string" && c.text.trim()
      ? { version: c.version, text: c.text }
      : null;
  return {
    state: "ready",
    receiptEmailed: typeof r.receipt_emailed === "boolean" ? r.receipt_emailed : null,
    consent,
  };
}

/** The line under the email field. A receipt is promised only when the config says one goes. */
export function emailStepNote(shipping: boolean, receiptEmailed: boolean | null): string {
  if (receiptEmailed === true) {
    return shipping
      ? "This is where your receipt goes. We ask for an address on the next step."
      : "This is where your receipt goes. Nothing else is needed.";
  }
  return shipping
    ? "We use this to find your order. We ask for an address on the next step."
    : "We use this to find your order. No address is needed.";
}

/** Why the order may not be sent yet, or null. The server (ecom22) reads a missing
 *  `consent_version` as NO consent shown: the order goes through and the buyer joins no list. So a
 *  POST without the words on screen would quietly drop a buyer the page meant to ask: the drawer
 *  refuses to send it instead. A shop whose config does not load cannot take the card on the next
 *  step either, so this stops nothing that would sell. */
export function consentProblem(info: EmailStepInfo | undefined): string | null {
  return consentVersionForBody(info)
    ? null
    : "We could not load this shop's checkout terms. Reload the page and try again. Nothing was charged.";
}

/** What the POST carries: the consent version the buyer was SHOWN, or nothing. */
export function consentVersionForBody(info: EmailStepInfo | undefined): string | undefined {
  if (!info || info.state !== "ready" || !info.consent) return undefined;
  return info.shownVersion === info.consent.version ? info.shownVersion : undefined;
}

/** `{n} left` once the note is within 100 of the cap, else null (no counter drawn). */
export function noteCounter(note: string): string | null {
  if (note.length < COUNTER_FROM) return null;
  return CHECKOUT_NOTE_WORDS.left(Math.max(0, NOTE_MAX - note.length));
}

/** What the POST carries: the trimmed note, or nothing at all for a blank one. */
export function noteForBody(note: string | undefined): string | undefined {
  const trimmed = (note ?? "").trim();
  return trimmed ? trimmed : undefined;
}

// ── The gift (BACKLOG-0325; on the cart step since 0370) ────────────────────────────────────
//
// "Gift?" sits with the note and the coupon on the cart step (John, 2026-10-05: "add a third option
// 'gift?' in label which adds a text box"). It replaced 0325's address-step box, so the address step
// is plain again: no recipient relabel and no address swap. The server's 0325 rules are unchanged.
// Like the note, the gift lives in the checkout's memory only, never in the cart's storage.

/** Every word the buyer reads about the gift, in one place (copy: Lisa, BP-4). The placeholder is
 *  the shop's (`GET /storefront` → `gift_placeholder`), so it is not here. */
export const CHECKOUT_GIFT_WORDS = {
  toggle: "Gift?",
  cardLabel: "Card message", // the box's accessible name, and the name a refusal uses
  done: "We'll write your card by hand.",
  left: (n: number) => `${n} left`,
} as const;

/** The card's size (`order_schemas.GIFT_MESSAGE_MAX` / `_LINES`): what fits by hand on 2 × 3.5in. */
export const CARD_MAX = 200;
export const CARD_LINES = 6;

/** The gift's share of the checkout's state, in memory only. `placeholder` is the shop's words
 *  for the card box, read with `offered`. */
export interface GiftState {
  offered: boolean;
  on: boolean;
  message: string;
  placeholder: string;
}

/** Offered only when the shop offers it AND something in the cart ships: a card needs a box. */
export function giftOffered(offered: boolean, lines: CartLine[]): boolean {
  return offered && needsShipping(lines);
}

/** The address step's labels, as the buyer reads them. */
export const SHIPPING_LABELS: Record<keyof ShippingFields, string> = {
  name: "Full name",
  line1: "Address",
  line2: "Apartment, suite",
  city: "City",
  region: "State or region",
  postal_code: "Postcode",
  country: "Country",
};

/**
 * BACKLOG-0331: a 422 from the checkout's own validation, said about the field the buyer typed.
 *
 * `fieldErrors` is FastAPI's `detail`, keyed by the field (`ecom-api.fieldErrorsFrom`). The
 * server's reason is a fragment ("must be one line", "is required") written to follow the label;
 * a length refusal is FastAPI's own sentence, so it is re-said with its number. Null when no
 * field the buyer can see is named, and the caller falls back to `messageForError`.
 */
export function messageForFieldError(
  fieldErrors: Record<string, string> | undefined,
  giftOn: boolean,
): string | null {
  for (const [key, msg] of Object.entries(fieldErrors ?? {})) {
    const label =
      key in SHIPPING_LABELS
        ? SHIPPING_LABELS[key as keyof ShippingFields]
        : key === "message" && giftOn
          ? CHECKOUT_GIFT_WORDS.cardLabel
          : null;
    if (!label) continue;
    const reason = /^Value error, (.+)$/.exec(msg)?.[1];
    const most = /at most (\d+) character/.exec(msg)?.[1];
    if (reason) return `${label} ${reason}.`;
    if (most) return `${label} must be ${most} characters or fewer.`;
    return `Check ${label}.`;
  }
  return null;
}

/** `{n} left`, always shown: the limit is physical and the buyer is composing to it. */
export function cardCounter(message: string): string {
  return CHECKOUT_GIFT_WORDS.left(Math.max(0, CARD_MAX - message.length));
}

export function lineCount(text: string): number {
  return text.split("\n").length;
}

/** The card held to its size as it is typed: six lines, then 200 characters. */
export function fitCard(text: string): string {
  return text.split("\n").slice(0, CARD_LINES).join("\n").slice(0, CARD_MAX);
}

/** A ticked gift needs a card before the order can be placed (FORMS-02). */
export function cardReady(gift: GiftState | undefined): boolean {
  if (!gift?.on) return true;
  const card = gift.message.trim();
  return card !== "" && card.length <= CARD_MAX && lineCount(card) <= CARD_LINES;
}

/** What the POST carries: the trimmed card while ticked, else nothing at all. */
export function giftForBody(
  gift: GiftState | undefined,
): { message: string } | undefined {
  const message = gift?.on ? gift.message.trim() : "";
  return message ? { message } : undefined;
}

/** Whether the order the server RECORDED is a gift (S4 review #2): `CheckoutResult.is_gift`, never
 *  the box. A buyer can tick it and then take the parcel out of the cart; the body then carried no
 *  card, so the done screen must neither promise one nor withhold "Thank you, {name}". An older
 *  response without the field reads as not a gift: no card was promised. */
export function sentGift(result: { is_gift?: boolean } | null | undefined): boolean {
  return result?.is_gift === true;
}
