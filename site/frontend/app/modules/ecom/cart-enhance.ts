// The cart's DOM half (ECOM-FRESH-M3a) — the buy controls, the cart button and the drawer.
// Lazily imported by the module's `pageEnhance` hook only when a page actually carries cart
// markup or a non-empty cart, so a brochure page pays nothing for it (BP-3).
//
// ─────────────────────────────────────────────────────────────────────────────────────────
// THE ENHANCER TRAP — read before changing anything here.
//
// The buy controls are markup emitted by `buildSellableBody`, so they live inside the container
// core re-syncs via `dangerouslySetInnerHTML`. React REPLACES those nodes while the wrapper
// survives: an enhancer that bound a listener to each button is left holding detached nodes and
// the button silently does nothing — on a COLD load only, which is why a warm dev server proves
// nothing (AC-M3a.02). That defect class cost M1b two cycles.
//
// Two defences, both required, neither sufficient alone:
//
//   1. ONE DELEGATED listener on the document. It survives any node swap because it was never
//      bound to a node that gets swapped. This is the video facade's pattern, and the fix the
//      Signup block had to be retrofitted with.
//   2. RE-APPLICATION on swap, which core's `useModuleEnhancers` already gives this seam: it
//      observes the container and calls `pageEnhance` again. Delegation alone would not restore
//      the `hidden` reveal below, because that is a MUTATION of a replaced node, not a listener.
//
// So: listeners are delegated (bind once, never re-bind), and everything this file INJECTS or
// MUTATES is idempotent, because it runs again on every swap.
// ─────────────────────────────────────────────────────────────────────────────────────────
//
// BACKLOG-0233: the cart is split into cart-shared, cart-button, cart-drawer, cart-checkout and
// cart-payment; this file keeps the note above and the wiring, and still exports everything it
// exported before, so no import of "./cart-enhance" changes.

import { sendEvent } from "../../lib/pageview-beacon";
import { addLine, removeLine, setQty } from "./cart-store";
import {
  canAdvance,
  destinationFor,
  nextStep,
  previousStep,
  type ShippingFields,
} from "./checkout-flow";
import { enhanceOptionSelects } from "./option-select";
import { syncButton } from "./cart-button";
import {
  closeDrawer,
  isOpen,
  openDrawer,
  backToCart,
  startCheckout,
  submitCheckout,
  syncNextEnabled,
} from "./cart-checkout";
import { renderDrawer } from "./cart-drawer";
import {
  releasePaymentMount,
  startPayment,
  tokeniseAuthnet,
} from "./cart-payment";
import {
  addonLineFrom,
  BUTTON_ID,
  cartState,
  DRAWER_ID,
  lineFromWrapper,
  read,
  syncVariantSelection,
  write,
} from "./cart-shared";

export { addonLineFrom } from "./cart-shared";
export { totalsRows } from "./cart-checkout";

// ── Wiring ────────────────────────────────────────────────────────────────────────────────

let bound = false;

/** One delegated click listener for every cart verb on the page. Bound ONCE per document. */
function bindOnce(): void {
  if (bound) return;
  bound = true;

  document.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    const add = target.closest("[data-tlr-cart-add]");
    const buy = target.closest("[data-tlr-cart-buy]");
    if (add || buy) {
      const wrapper = (add ?? buy)?.closest<HTMLElement>("[data-tlr-line]");
      const line = wrapper ? lineFromWrapper(wrapper) : null;
      if (!line) return;
      // The product page's own QTY control (2026-08-03). `addLine` has always taken a
      // quantity; before this there was simply nothing on the page to set it, so a buyer
      // added one and corrected it in the drawer. Absent (or junk) falls back to 1, and
      // `addLine` clamps against the line's own max — the page cannot talk the cart past
      // available stock.
      const qtyField =
        wrapper?.querySelector<HTMLInputElement>("[data-tlr-qty]");
      const wanted = Number(qtyField?.value);
      const qty =
        Number.isFinite(wanted) && wanted >= 1 ? Math.floor(wanted) : 1;
      write(addLine(read(), line, qty));
      // BACKLOG-0283b: "added to cart" for Shop analytics. The cart lives in this browser,
      // so without this the step leaves no trace anywhere (ADR-0107).
      sendEvent("ecom.cart_add", { slug: line.slug });
      // The add-on (John, 2026-09-17): a checked "add a chain?" is a SECOND line — the
      // add-on's own page, price and stock, one per product bought, removable on its own in
      // the drawer. Nothing about it is special downstream: checkout reprices and reserves
      // it like any other line.
      const addonBox = wrapper?.querySelector<HTMLInputElement>(
        "[data-tlr-addon]:checked",
      );
      const addon = addonBox ? addonLineFrom(addonBox) : null;
      if (addon) write(addLine(read(), addon, qty));
      syncButton();
      // The verbs diverge (ECOM-FRESH-M3d). `destinationFor` owns the rule and is unit-tested;
      // this branch only mounts it. `startCheckout` seeds the flow at its first step and
      // renders; `openDrawer` then unhides and takes focus — so Buy Now lands the buyer on the
      // email field rather than in a basket they did not ask for.
      if (destinationFor(add ? "add" : "buy") === "checkout") {
        startCheckout();
      }
      openDrawer();
      return;
    }

    if (target.closest("[data-tlr-cart-open]")) {
      openDrawer();
      return;
    }

    if (target.closest("[data-tlr-pay-submit]")) {
      // Delegated like every other verb here, so it survives the drawer re-rendering under
      // it. `charging` gates a double-submit: two dispatches would tokenise the same card
      // twice and the second charge would 409 against a paid transaction.
      if (cartState.checkout?.paymentConfig && !cartState.checkout.charging) {
        tokeniseAuthnet(cartState.checkout.paymentConfig);
      }
      return;
    }

    if (target.closest("[data-tlr-checkout-start]")) {
      startCheckout();
      return;
    }
    if (target.closest("[data-tlr-checkout-back]") && cartState.checkout) {
      // Back from the card form is back to the cart, as it was (BACKLOG-0369).
      if (cartState.checkout.step === "payment") {
        void stepBackFromPayment();
        return;
      }
      const back = previousStep(cartState.checkout.step, read());
      if (back) {
        cartState.checkout.step = back;
        cartState.checkout.error = null;
        cartState.checkout.notice = null;
        renderDrawer();
      }
      return;
    }
    if (target.closest("[data-tlr-checkout-next]") && cartState.checkout) {
      const lines = read();
      if (
        cartState.checkout.submitting ||
        !canAdvance(cartState.checkout.step, {
          email: cartState.checkout.email,
          shipping: cartState.checkout.shipping,
          lines,
          gift: cartState.checkout.gift,
        })
      ) {
        return;
      }
      if (cartState.checkout.step === "review") {
        void submitCheckout();
      } else {
        cartState.checkout.step = nextStep(cartState.checkout.step, lines);
        cartState.checkout.error = null;
        // The notice explained the LAST move; moving again makes it stale.
        cartState.checkout.notice = null;
        renderDrawer();
      }
      return;
    }
    if (target.closest("[data-tlr-cart-close]")) {
      closeDrawer();
      return;
    }

    const remove = target.closest<HTMLElement>("[data-tlr-cart-remove]");
    if (remove?.dataset.tlrCartRemove) {
      write(removeLine(read(), remove.dataset.tlrCartRemove));
      syncButton();
      renderDrawer();
      return;
    }

    // A click on the backdrop — the drawer's own box stops the event, so reaching here means
    // the click landed outside it. Two things it must NOT dismiss:
    //
    //   1. A checkout in progress. A stray click should never discard a typed email and
    //      address; Escape and Close are the ways out, and both are deliberate.
    //   2. The consent bar, which floats ABOVE the drawer and is frequently raised BY the
    //      checkout itself. Found in a browser: answering it closed the drawer underneath
    //      and lost the buyer's typing. `data-tlr-consent` is core's marker for exactly this.
    if (
      isOpen() &&
      !cartState.checkout &&
      !target.closest(`#${DRAWER_ID}`) &&
      !target.closest(`#${BUTTON_ID}`) &&
      !target.closest("[data-tlr-consent]")
    ) {
      closeDrawer();
    }
  });

  document.addEventListener("change", (event) => {
    const field = event.target;
    if (
      field instanceof HTMLSelectElement &&
      field.dataset.tlrVariant !== undefined
    ) {
      const wrapper = field.closest<HTMLElement>("[data-tlr-line]");
      if (wrapper) syncVariantSelection(wrapper);
      return;
    }
    if (!(field instanceof HTMLInputElement)) return;
    const key = field.dataset.tlrCartQty;
    if (!key) return;
    write(setQty(read(), key, Number(field.value)));
    syncButton();
    renderDrawer();
  });

  // `input`, not `change`: whether Continue is enabled must track what is being TYPED, not
  // what is committed on blur — otherwise a filled-in form sits behind a dead button until
  // the buyer clicks elsewhere, which reads as a broken form.
  document.addEventListener("input", (event) => {
    const el = event.target;
    if (!(el instanceof HTMLInputElement) || !cartState.checkout) return;

    if (el.dataset.tlrCheckoutEmail !== undefined) {
      cartState.checkout.email = el.value;
      syncNextEnabled();
      return;
    }
    const name = el.dataset.tlrCheckoutField as
      | keyof ShippingFields
      | undefined;
    if (name) {
      cartState.checkout.shipping = {
        ...cartState.checkout.shipping,
        [name]: el.value,
      };
      syncNextEnabled();
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && isOpen()) closeDrawer();
  });

  // The cart is per-BROWSER, not per-tab (AC-M3a.06). Two open tabs are one cart, so a change
  // in either is reflected in both rather than the second tab overwriting the first on its next
  // write. `storage` fires only in the OTHER tabs, so this cannot loop.
  window.addEventListener("storage", () => {
    syncButton();
    if (isOpen()) renderDrawer();
  });
}

/**
 * The module's enhancement entry point. Runs on every public page render AND again whenever
 * React swaps the rendered container, so everything it does is idempotent.
 */
export function enhanceCart(root: Document): () => void {
  bindOnce();

  // Reveal the buy controls: they are emitted `hidden` because a cart cannot work without
  // JavaScript, and a dead button is worse than no button (PQ-5). Running here — inside the
  // re-applied hook — is what keeps them revealed after a container swap.
  for (const group of root.querySelectorAll<HTMLElement>(
    "[data-tlr-line] [data-tlr-controls][hidden]",
  )) {
    group.hidden = false;
  }

  // A sellable with options starts with its buy control DISABLED and no choice made. This
  // runs on EVERY application — including core's re-application after a container swap —
  // because the swap restores the server's markup, and the server cannot know what the buyer
  // had already chosen. Without it the control is live before a size is picked, which is how
  // someone buys the wrong one. A sellable with no options is untouched.
  //
  // It was missing until the e2e caught it: the unit tests prove the arithmetic and the
  // markup, and neither can see a wire that was never connected.
  // The option selects become the Select primitive's public twin before anything reads them;
  // the native select stays the value the sync below reads (option-select.ts).
  enhanceOptionSelects(root);
  for (const group of root.querySelectorAll<HTMLElement>("[data-tlr-line]")) {
    syncVariantSelection(group);
  }

  syncButton();
  if (isOpen()) renderDrawer();

  // No teardown of the delegated listeners: they are bound once per document and are correct
  // for every subsequent page. Removing and re-adding them on each re-application would
  // reintroduce exactly the rebinding race this design exists to avoid.
  return () => {};
}

/**
 * Back from the card form (BACKLOG-0369): `backToCart` releases the hold and hands the cart its
 * lines; this half owns the card mount and the one sentence about it.
 *
 * LEAVING THE PAYMENT STEP THROWS THE CARD AWAY, and until 2026-08-02 it did so in silence. The
 * back link sits 16px under Pay, so it is genuinely easy to hit by accident (John) — and the buyer
 * returned with no idea why their typing had vanished. The digits are NOT preserved, deliberately:
 * keeping a PAN in our own state is the one thing this architecture exists to avoid, so the honest
 * move is to SAY it is gone. The live `value` PROPERTY is read, not a `[value]` attribute selector —
 * the attribute holds the initial markup value and never changes as someone types.
 */
async function stepBackFromPayment(): Promise<void> {
  const hadCardData = [
    ...(cartState.paymentMountEl?.querySelectorAll<HTMLInputElement>("[data-tlr-pay-field]") ??
      []),
  ].some((i) => i.value.trim() !== "");
  // No release while the processor's HOSTED form is up: the charge runs in their frame (S3).
  const hosted = !!cartState.checkout?.paymentToken;
  if (!(await backToCart({ release: !hosted })) || !cartState.checkout) return;
  releasePaymentMount();
  cartState.checkout.notice = hadCardData
    ? "Your card details were cleared. You will re-enter them at the payment step."
    : null;
  renderDrawer();
}
