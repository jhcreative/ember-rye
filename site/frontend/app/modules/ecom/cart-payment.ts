// Payment — the hosted-form handoff (M4) and the provider-agnostic in-page mount (M5).
// Part of the cart's DOM half, split out of cart-enhance.ts (BACKLOG-0233) — read THE ENHANCER
// TRAP note at the top of that file before changing anything here.

import {
  confirmPayment,
  fetchPaymentConfig,
  postPay,
  postPaymentToken,
  reportPaymentScripts,
} from "./ecom-api";
import {
  CARD_FORM_UNAVAILABLE,
  messageForPaymentError,
  payFailureIsRetryable,
} from "./checkout-flow";
import {
  canMount,
  CARD_FIELD_CHARS,
  CARD_FIELD_MAX_LENGTH,
  cardFieldProblem,
  digitsOnly,
  formatCardNumber,
  isProviderConfigFailure,
  observedScriptOrigins,
  type PaymentConfig,
  scriptElementId,
  tokenFromProviderResponse,
} from "./payment-mount";
// A cycle with cart-checkout (it imports startPayment from here) that is safe: each side only
// calls the other inside an event handler, long after both modules have evaluated.
import { backToCart } from "./cart-checkout";
import { renderDrawer } from "./cart-drawer";
import { cartState } from "./cart-shared";

// ── Payment (ECOM-FRESH-M4) ────────────────────────────────────────────────────────────
//
// The card form is Authorize.net's own page, rendered in an iframe on THEIR origin. Nothing
// here ever sees a card number — this file's whole job is to hand over an opaque token, size
// the frame, and listen for "the buyer is done".
//
// THE MESSAGES ARE DISPLAY SIGNAL ONLY. A `transactResponse` closes the overlay and asks OUR
// SERVER to confirm; it never marks anything paid by itself. The worst a forged message can
// do is close an overlay, because fulfilment authority is the signed webhook plus the
// server-side confirmation and nothing else.

export const PAYMENT_FRAME_ID = "tlr-payment-frame";

/**
 * POST the token into the iframe.
 *
 * A form POST rather than a URL: Accept Hosted takes the token in a form field, and putting
 * a 2000-character token in a query string is how a request meets a proxy's URL limit.
 */
function submitTokenToFrame(
  formUrl: string,
  token: string,
  frameName: string,
): void {
  const form = document.createElement("form");
  form.method = "POST";
  form.action = formUrl;
  form.target = frameName;
  form.style.display = "none";
  const field = document.createElement("input");
  field.type = "hidden";
  field.name = "token";
  field.value = token;
  form.appendChild(field);
  document.body.appendChild(form);
  form.submit();
  form.remove();
}

let paymentListenerBound = false;

export function bindPaymentListener(): void {
  if (paymentListenerBound) return;
  paymentListenerBound = true;

  window.addEventListener("message", (event) => {
    // ORIGIN CHECK FIRST. The relay page posts from OUR origin (it is served from our
    // public/ root), so anything from elsewhere is not ours to act on — and acting on it
    // would let any embedding page drive our overlay.
    if (event.origin !== window.location.origin) return;
    if (typeof event.data !== "string" || !cartState.checkout) return;

    const params = new URLSearchParams(event.data);
    const action = params.get("action");

    if (action === "resizeWindow") {
      const frame = document.getElementById(PAYMENT_FRAME_ID);
      const height = Number(params.get("height"));
      // Clamped: a hostile or garbled height must not turn the overlay into a 40,000px
      // scroll trap. The floor keeps a mid-load frame from collapsing to nothing.
      if (frame && Number.isFinite(height)) {
        // HONOUR THE HEIGHT THEY ASK FOR, generously. A frame shorter than its content
        // scrolls INSIDE the processor's page — a second scrollbar we cannot style, next to
        // ours. Give them the full height and the only scroll is our panel's. The ceiling
        // is a sanity bound against a garbled message, not a layout choice.
        frame.style.height = `${Math.min(Math.max(height, 320), 2400)}px`;
      }
      return;
    }

    if (action === "cancel") {
      // The buyer backed out of the processor's form: back to the cart, as Back does (0369's
      // cold review, B1 — this used to land on a review rendered from the emptied cart). Their
      // form said cancel, so nothing is charging there and the hold can be let go.
      void backToCart({ release: true }).then((back) => {
        if (!back || !cartState.checkout) return;
        releasePaymentMount();
        cartState.checkout.notice = "Payment cancelled. Nothing was charged.";
        renderDrawer();
      });
      return;
    }

    if (action === "transactResponse") {
      const raw = params.get("response");
      let providerId = "";
      try {
        providerId = String(JSON.parse(raw ?? "{}").transId ?? "");
      } catch {
        providerId = "";
      }
      void finishPayment(providerId);
    }
  });
}

/**
 * The buyer came out of the card form. Ask OUR server what actually happened.
 *
 * The id the iframe handed over is a lookup key and nothing more — the server reads the
 * status and the amount from Authorize.net before it moves the row. So a buyer who tampers
 * with the message learns only that we asked and were told no.
 */
async function finishPayment(providerTransactionId: string): Promise<void> {
  if (!cartState.checkout?.result) return;
  const state = providerTransactionId
    ? await confirmPayment(
        cartState.checkout.result.transaction_id,
        providerTransactionId,
      )
    : null;
  if (!cartState.checkout) return;
  cartState.checkout.paidState = state;
  cartState.checkout.step = "done";
  renderDrawer();
}

/**
 * Start the payment step: ask for a token, then hand the buyer to the processor.
 *
 * A shop with no processor configured lands on `done` with the honest unpaid wording rather
 * than an error — the order IS recorded, and telling someone their order failed when it did
 * not would be the more expensive lie.
 */
// ── The provider-agnostic mount (ECOM-FRESH-M5) ───────────────────────────────────────────
//
// THE NODE OUTLIVES THE RENDER, and that is the whole trick. The payment step sits inside
// the container core re-syncs via `dangerouslySetInnerHTML`, and `renderDrawer()` rebuilds
// the drawer's children on every state change — so a card widget built during render would
// be destroyed and rebuilt underneath the processor's SDK. For at least one processor that
// is not recoverable: Accept UI binds to `.AcceptUI` buttons when its script loads, so a
// button replaced afterwards is inert, and it fails SILENTLY — a button that does nothing.
//
// So the mount is built ONCE, held here, and re-APPENDED by the renderer rather than
// re-created. Appending a node that is already in the DOM moves it; it does not clone it,
// so the SDK's binding travels with it. `releasePaymentMount()` is the only thing that
// drops it, and it runs when a flow starts or ends — never mid-payment.
// `paymentMountEl` is `cartState.paymentMountEl` (BACKLOG-0233).
let paymentHandlerBound = false;

/** The global name Accept UI's `data-responseHandler` points at. */
const PAYMENT_RESPONSE_HANDLER = "tlrPaymentResponse";

export function releasePaymentMount(): void {
  cartState.paymentMountEl?.remove();
  cartState.paymentMountEl = null;
}

/**
 * Load the processor's SDK exactly once per page.
 *
 * Keyed on a deterministic id (`scriptElementId`) rather than a flag, because the enhancer
 * itself can be re-imported: the DOM is the honest record of whether the script is already
 * there. Loading twice would run the SDK twice and, for at least one processor, register
 * two sets of handlers on the same fields.
 */
function loadProviderScript(config: PaymentConfig): Promise<boolean> {
  const id = scriptElementId(config.provider);
  const existing = document.getElementById(id);
  if (existing) {
    return existing.dataset.tlrLoaded === "1"
      ? Promise.resolve(true)
      : new Promise((resolve) => {
          existing.addEventListener("load", () => resolve(true), {
            once: true,
          });
          existing.addEventListener("error", () => resolve(false), {
            once: true,
          });
        });
  }
  return new Promise((resolve) => {
    const script = document.createElement("script");
    script.id = id;
    script.src = config.script_url;
    script.async = true;
    script.addEventListener(
      "load",
      () => {
        script.dataset.tlrLoaded = "1";
        resolve(true);
      },
      { once: true },
    );
    // A blocked or failed SDK must not leave the buyer on a spinner. It resolves false and
    // becomes the honest "we could not start the payment" ending — which is also what a CSP
    // refusal looks like from here, and the reason the scaffold's script-src contribution
    // had to land before this code could work at all (ADR-0060 §5.4).
    script.addEventListener(
      "error",
      () => {
        // Take the failed tag out, so a RETRY (the blocked ending's one action) appends a
        // fresh one instead of listening forever on an element that already errored.
        script.remove();
        resolve(false);
      },
      { once: true },
    );
    document.head.appendChild(script);
  });
}

/**
 * Build the processor's own card fields, inside our drawer.
 *
 * NO CARD INPUT IS OURS (ADR-0060 §5.1). We render the processor's launcher and the
 * processor renders the fields; there is no `<input>` here that could take a PAN, and the
 * API has no field that would accept one. Everything that differs per processor comes from
 * `payment-mount.ts` — this function's shape is the same for all three.
 */
export function buildPaymentMount(config: PaymentConfig): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "tlr-checkout__pay";
  wrap.dataset.tlrPayMount = config.provider;

  if (config.provider === "authnet") {
    // OUR OWN FIELDS (ADR-0060 revised 2026-08-02). Accept.js is a tokeniser, not a UI: we
    // render the inputs, it reads them and returns an opaque pair. That is the only
    // Authorize.net product that produces the same inline form as Stripe's Payment Element
    // and Square's Web Payments SDK — AcceptUI.js would give a lightbox modal instead, which
    // is the difference AC-M5.09 exists to remove.
    //
    // THE PAN IS IN THIS DOM AND NOWHERE ELSE OF OURS. These inputs carry no `name`, so they
    // cannot be serialised into a form POST by accident; `autocomplete` is on because a
    // password manager filling a card is a real convenience and the value never leaves the
    // page except to Authorize.net. Nothing here is read into our own state, logged, or sent
    // to our server — `tokeniseAuthnet` hands the values straight to `Accept.dispatchData`
    // and lets them go out of scope.
    // TWO ROWS, and the split is structural rather than left to wrapping (John, 2026-08-03).
    // The card number takes a row of its own at the standard field width; the expiry pair and
    // the security code share the row beneath at the width a 2–4 digit value actually needs.
    // A field sized to its content is the same rule the rest of the app follows (PQ-15) — a
    // full-width box for "MM" invites the buyer to wonder what else belongs in it.
    //
    // A ROW ELEMENT rather than `flex-wrap`, because wrapping is a function of the container's
    // width: at this panel's 640px the card number and two of the three short fields fit on
    // one line, so the layout would break in the wrong place on its own.
    // Row 2 (John, 2026-09-08): expiry month + year grouped to the LEFT with a wider gap
    // between them, the security code alone on the RIGHT. The row is a deliberate
    // edge-spread (PQ-13's explicit override) — two groups with different jobs.
    // The two rows share ONE column whose width is the card number's real box, so the code's
    // right edge lands on the card number's right edge without a second number anywhere —
    // the first cut derived the row width from `ch` in the LABEL's font and the code wrapped
    // under the expiry pair (measured on er-0953: row 243px, card box 250px).
    const cardForm = document.createElement("div");
    cardForm.className = "tlr-checkout__cardform";
    const compactRow = document.createElement("div");
    compactRow.className = "tlr-checkout__payrow";
    const expiry = document.createElement("div");
    expiry.className = "tlr-checkout__expiry";
    compactRow.appendChild(expiry);

    for (const f of AUTHNET_FIELDS) {
      const label = document.createElement("label");
      const compact = f.key !== "cardNumber";
      label.className = compact
        ? "tlr-checkout__field tlr-checkout__field--compact"
        : "tlr-checkout__field tlr-checkout__field--card";
      const span = document.createElement("span");
      span.className = "tlr-checkout__label";
      span.textContent = f.label;
      const input = document.createElement("input");
      input.className = "tlr-checkout__input";
      input.type = "text";
      input.inputMode = f.inputMode;
      input.autocomplete = f.autocomplete;
      input.placeholder = f.placeholder;
      input.dataset.tlrPayField = f.key;
      // A hard ceiling per field, so "203011" cannot be typed into a year box in the first
      // place (found on the sandbox, 2026-09-08). The shape check in `tokeniseAuthnet` is the
      // second half. The limit rides the field definition itself — no parallel record to
      // forget when a field is added.
      input.maxLength = f.maxLength;
      // THE VISIBLE LABEL IS SHORTENED, THE ACCESSIBLE ONE IS NOT. "Code" fits the column
      // and reads fine beside its neighbours; "Code" alone announced on a payment form does
      // not, so the screen-reader name stays "Security code" (John shortened the visible
      // labels 2026-08-03 — shortening what a blind buyer hears was not part of that).
      input.setAttribute("aria-label", f.srLabel ?? f.label);
      // "Just big enough + padding for the expected data" (John, 2026-09-08): the box is
      // drawn for exactly this many characters of ITS OWN font — the stylesheet turns the
      // number into a width. A full-width box for "MM" reads as a question about what else
      // might belong in it.
      input.style.setProperty("--tlr-chars", String(f.chars));
      // Shape as the buyer types: the card number falls into groups of four, the short
      // boxes take digits only. `formatCardNumber` / `digitsOnly` are pure and unit-tested;
      // the digits are what leave the page (`tokeniseAuthnet` strips the spaces).
      input.addEventListener("input", () => {
        const next =
          f.key === "cardNumber"
            ? formatCardNumber(input.value)
            : digitsOnly(input.value, f.maxLength);
        if (next !== input.value) input.value = next;
      });
      label.append(span, input);
      // Still a descendant of the mount either way, so the `[data-tlr-pay-field]` lookups
      // that read these for tokenising and for the cleared-card notice are unaffected.
      // A one-digit month becomes two on the way out ("9" → "09"): the box is drawn for
      // two, the validator asks for two, and the buyer should not be sent back for a zero.
      if (f.key === "month") {
        input.addEventListener("blur", () => {
          if (/^\d$/.test(input.value))
            input.value = input.value.padStart(2, "0");
        });
      }
      if (f.key === "cardNumber") cardForm.appendChild(label);
      else if (f.key === "cardCode") compactRow.appendChild(label);
      else expiry.appendChild(label);
    }
    cardForm.appendChild(compactRow);
    wrap.appendChild(cardForm);

    const pay = document.createElement("button");
    pay.type = "button";
    // THE SAME CLASS as every other forward action. To the buyer this IS the Place-order
    // button one step later, and the old rule only *described* itself as matching it —
    // which meant the two skins drifted the moment one was touched (John, 2026-08-03).
    pay.className = "tlr-cart-cta tlr-checkout__pay-button";
    pay.dataset.tlrPaySubmit = "";
    pay.textContent = "Pay";
    wrap.appendChild(pay);
  }

  return wrap;
}

/** The four values Accept.js needs. Order is the order a card is read off the card. */
const AUTHNET_FIELDS = [
  {
    key: "cardNumber",
    maxLength: CARD_FIELD_MAX_LENGTH.cardNumber,
    chars: CARD_FIELD_CHARS.cardNumber,
    label: "Card number",
    placeholder: "1234 5678 9012 3456",
    inputMode: "numeric" as const,
    autocomplete: "cc-number" as const,
  },
  {
    key: "month",
    maxLength: CARD_FIELD_MAX_LENGTH.month,
    chars: CARD_FIELD_CHARS.month,
    label: "Month",
    srLabel: "Expiry month",
    placeholder: "MM",
    inputMode: "numeric" as const,
    autocomplete: "cc-exp-month" as const,
  },
  {
    key: "year",
    maxLength: CARD_FIELD_MAX_LENGTH.year,
    chars: CARD_FIELD_CHARS.year,
    label: "Year",
    srLabel: "Expiry year",
    placeholder: "YYYY",
    inputMode: "numeric" as const,
    autocomplete: "cc-exp-year" as const,
  },
  {
    key: "cardCode",
    maxLength: CARD_FIELD_MAX_LENGTH.cardCode,
    chars: CARD_FIELD_CHARS.cardCode,
    label: "Code",
    srLabel: "Security code",
    placeholder: "123",
    inputMode: "numeric" as const,
    autocomplete: "cc-csc" as const,
  },
];

/**
 * Hand the card straight to Authorize.net and keep only what comes back.
 *
 * The values are read out of the DOM at the moment of dispatch and never stored anywhere
 * else — not in `checkout`, not in a closure that outlives this call. `Accept.dispatchData`
 * posts them to Authorize.net from the browser; our server sees only the opaque pair.
 */
export function tokeniseAuthnet(config: PaymentConfig): void {
  const el = cartState.paymentMountEl;
  const accept = (
    window as unknown as {
      Accept?: { dispatchData: (d: unknown, h: string) => void };
    }
  ).Accept;
  if (!el || !accept || cartState.checkout?.releasing) return;
  const value = (key: string) =>
    el
      .querySelector<HTMLInputElement>(`[data-tlr-pay-field="${key}"]`)
      ?.value.trim() ?? "";

  // SHAPE FIRST, IN OUR WORDS. Accept.js refuses a malformed expiry with an E_WC code the
  // drawer cannot always tell from a configuration failure, and the buyer then reads that
  // the SHOP is broken when their year box holds six digits. Say which field, and stop here
  // — nothing has been dispatched, so nothing has to be undone.
  const problem = cardFieldProblem({
    cardNumber: value("cardNumber"),
    month: value("month"),
    year: value("year"),
    cardCode: value("cardCode"),
  });
  if (problem) {
    if (cartState.checkout) {
      cartState.checkout.error = problem;
      renderDrawer();
    }
    return;
  }

  accept.dispatchData(
    {
      authData: {
        clientKey: config.values.clientKey ?? "",
        apiLoginID: config.values.apiLoginId ?? "",
      },
      cardData: {
        cardNumber: value("cardNumber").replace(/\s+/g, ""),
        month: value("month"),
        year: value("year"),
        cardCode: value("cardCode"),
      },
    },
    PAYMENT_RESPONSE_HANDLER,
  );
}

/**
 * Take the processor's tokenised response and charge it, server-side.
 *
 * Registered ONCE on `window` because Accept UI's `data-responseHandler` names a global.
 * It reads `checkout` at call time rather than closing over it, so a handler registered for
 * an earlier order cannot charge a later one.
 */
function bindPaymentResponseHandler(): void {
  if (paymentHandlerBound) return;
  paymentHandlerBound = true;
  (window as unknown as Record<string, unknown>)[PAYMENT_RESPONSE_HANDLER] = (
    response: unknown,
  ) => {
    void handleProviderToken(response);
  };
}

async function handleProviderToken(response: unknown): Promise<void> {
  const state = cartState.checkout;
  // `releasing`: Back is letting go of this hold, so a token that lands now is dropped (S2).
  if (!state?.result || !state.paymentConfig || state.charging || state.releasing) return;

  const token = tokenFromProviderResponse(
    state.paymentConfig.provider,
    response,
  );
  if (!token) {
    // TWO DIFFERENT FAILURES, and telling them apart is the whole point. A shop whose keys
    // are wrong must never send the buyer back to check a card that is perfectly fine —
    // they would retype it, try a second card, and none of it could work. Nothing they own
    // is broken. Found live on 2026-08-02, when a mismatched client key produced E_WC_21 and
    // this code told the buyer to check their card.
    state.error = isProviderConfigFailure(response)
      ? "This shop's card payments are not set up correctly, so we could not take payment. Your order is recorded and nothing has been charged — please contact the shop."
      : "We could not read the card details. Your order is recorded and nothing has been charged — please check the details and try again.";
    renderDrawer();
    return;
  }

  state.charging = true;
  state.error = null;
  renderDrawer();

  const outcome = await postPay(state.result.transaction_id, token);
  if (!cartState.checkout) return; // the drawer was closed mid-flight
  cartState.checkout.charging = false;

  if (outcome.ok) {
    // THE SERVER'S STATE, never the SDK's. The widget saying "approved" is not evidence;
    // our own row is (AC-M5.02).
    cartState.checkout.paidState = outcome.state ?? null;
    cartState.checkout.step = "done";
    releasePaymentMount();
    renderDrawer();
    return;
  }

  cartState.checkout.error = messageForPaymentError(
    outcome.code ?? null,
    outcome.status ?? 0,
  );
  // A DECLINE LEAVES THE BUYER WHERE THEY CAN TRY AGAIN (AC-M5.10): the order is still
  // held, the fields are still mounted, and another card is one click away — and so does a
  // payment already in progress elsewhere (DOD-3 M-2). Only an ending the order cannot come
  // back from moves to `done`.
  const retryable = payFailureIsRetryable(
    outcome.code ?? null,
    outcome.status ?? 0,
  );
  if (!retryable) {
    cartState.checkout.step = "done";
    releasePaymentMount();
  }
  renderDrawer();
}

export async function startPayment(): Promise<void> {
  if (!cartState.checkout?.result) return;
  cartState.checkout.step = "payment";
  cartState.checkout.paymentToken = null;
  cartState.checkout.paymentConfig = null;
  cartState.checkout.error = null;
  renderDrawer();

  // The in-page shape first (M5). A shop that cannot mount falls back to the hosted shape
  // (M4), which ADR-0060 deliberately KEPT rather than removed — a client who wants no
  // payment surface on their own pages is still expressible.
  const config = await fetchPaymentConfig();
  if (!cartState.checkout) return;

  if (config.ok) {
    const mountable: PaymentConfig = {
      provider: config.provider ?? "",
      script_url: config.script_url ?? "",
      values: config.values ?? {},
    };
    if (canMount(mountable)) {
      // SDK FIRST, THEN THE FIELDS — and this is the opposite of what AcceptUI.js required.
      //
      // AcceptUI.js scanned the document for `.AcceptUI` buttons when it ran, so its launcher
      // had to exist BEFORE the script loaded or it was silently inert. Accept.js does not
      // scan anything: it simply defines `window.Accept`, and our Pay button calls
      // `dispatchData` itself. So the safe order inverts — render the card fields only once
      // the tokeniser is actually there, and a buyer never sees a Pay button that cannot pay.
      bindPaymentResponseHandler();
      const loaded = await loadProviderScript(mountable);
      if (!cartState.checkout) return;
      if (loaded) {
        cartState.checkout.paymentConfig = mountable;
        renderDrawer();
        // AC-M5.07 — take the inventory AFTER the provider's SDK has run, which is the only
        // moment it reflects what actually executes on a live payment surface. Not awaited:
        // a detection control must never delay or break the buy path.
        void reportPaymentScripts(observedScriptOrigins(document, performance));
        return;
      }

      // The SDK did not load — most often a CSP refusal or a blocked third party. Render no
      // fields at all rather than a card form that cannot tokenise, and say what happened —
      // as BLOCKED, not done (BACKLOG-0183): nothing was charged, the order is still held,
      // and the retry is the fix once the configuration is.
      cartState.checkout.paymentConfig = null;
      releasePaymentMount();
      cartState.checkout.error = CARD_FORM_UNAVAILABLE;
      cartState.checkout.step = "blocked";
      renderDrawer();
      return;
    }
  }

  const outcome = await postPaymentToken(
    cartState.checkout.result.transaction_id,
  );
  if (!cartState.checkout) return;

  if (!outcome.ok) {
    cartState.checkout.error = messageForPaymentError(
      outcome.code,
      outcome.status,
    );
    // BLOCKED only when a retry can succeed — the shop did not answer (status 0). A
    // refusal the server MEANT is an ending, as it was before BACKLOG-0183: no processor
    // configured (the order is recorded for the merchant to follow up), not public HTTPS,
    // an expired hold — a "Try again" on any of those loops forever and "held for 30
    // minutes" is untrue for an expired one (Cesar's cold review of v0.9.88, #2).
    cartState.checkout.step = outcome.status === 0 ? "blocked" : "done";
    renderDrawer();
    return;
  }

  cartState.checkout.paymentToken = {
    token: outcome.token,
    form_url: outcome.form_url,
  };
  renderDrawer();
  // Rendered first, then posted into: the frame has to exist before anything targets it.
  submitTokenToFrame(outcome.form_url, outcome.token, PAYMENT_FRAME_ID);
}
