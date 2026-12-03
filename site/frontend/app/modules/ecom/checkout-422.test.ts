// BACKLOG-0331 (cold review #2): the path from FastAPI's 422 to the sentence the buyer reads,
// through `postCheckout` and `submitCheckout`, not only the pure `messageForFieldError`.
//
// `frontend-react` has no jsdom, so the drawer's DOM collaborators are stubbed: this pins the
// wiring (fetch -> fieldErrors -> checkout.error), and the drawer's rendering of `error` is the
// same line every other refusal already takes.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./cart-drawer", () => ({
  drawerBody: vi.fn(),
  drawerEl: vi.fn(),
  drawerHead: vi.fn(),
  lineRow: vi.fn(),
  renderDrawer: vi.fn(),
}));
vi.mock("./cart-button", () => ({ syncButton: vi.fn() }));
vi.mock("./cart-payment", () => ({
  bindPaymentListener: vi.fn(),
  buildPaymentMount: vi.fn(),
  PAYMENT_FRAME_ID: "x",
  releasePaymentMount: vi.fn(),
  startPayment: vi.fn(),
}));
vi.mock("../../lib/pageview-beacon", () => ({ sendEvent: vi.fn() }));

import { CART_KEY, type CartLine } from "./cart-store";
import { submitCheckout } from "./cart-checkout";
import { postCheckout } from "./ecom-api";
import { cartState, type CheckoutState } from "./cart-shared";
import { EMPTY_SHIPPING, messageForError } from "./checkout-flow";
import { startExtras } from "./checkout-extras";

const realFetch = globalThis.fetch;
const SHOWN = { version: "checkout-v2", text: "I understand my email is used for my order." };
const ONE_LINE = "Value error, must be one line"; // the server's 422 `msg` for a line break
const parcel: CartLine = {
  page_id: "p-mug",
  slug: "mug",
  title: "Mug",
  sellable_kind: "physical_good",
  price_cents: 1600,
  price_display: "$16.00",
  variant: [],
  qty: 1,
  max_qty: 10,
};

function fastapi422(field: string, msg: string): Response {
  const detail = [{ type: "value_error", loc: ["body", "shipping", field], msg, input: "x" }];
  return new Response(JSON.stringify({ detail }), {
    status: 422,
    headers: { "content-type": "application/json" },
  });
}

function checkoutState(giftOn: boolean): CheckoutState {
  const extras = startExtras();
  return {
    step: "review",
    email: "buyer@example.com",
    shipping: {
      ...EMPTY_SHIPPING,
      name: "Ann Lee",
      line1: "12 Elm St",
      city: "Dayton",
      postal_code: "45402",
      country: "US",
    },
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
    note: extras.note,
    gift: { ...extras.gift, offered: giftOn, on: giftOn, message: giftOn ? "Love, Ann" : "" },
    // The email step showed the consent words (BACKLOG-0337), so the order may be sent.
    emailStep: { state: "ready", receiptEmailed: true, consent: SHOWN, shownVersion: SHOWN.version },
  } as CheckoutState;
}

beforeEach(() => {
  const store = new Map<string, string>([[CART_KEY, JSON.stringify([parcel])]]);
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    },
  });
});

afterEach(() => {
  globalThis.fetch = realFetch;
  cartState.checkout = null;
  vi.unstubAllGlobals();
});

describe("a FastAPI 422 reaches the buyer as the field's own sentence", () => {
  it("postCheckout carries the field and its reason", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(fastapi422("line1", ONE_LINE));
    const outcome = await postCheckout({});
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.status).toBe(422);
    expect(outcome.fieldErrors).toEqual({ line1: ONE_LINE });
  });

  it("submitCheckout sets checkout.error to the named field, and the cart is kept", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(fastapi422("line1", ONE_LINE));
    cartState.checkout = checkoutState(false);
    await submitCheckout();
    expect(cartState.checkout?.error).toBe("Address must be one line.");
    expect(cartState.checkout?.submitting).toBe(false);
    expect(window.localStorage.getItem(CART_KEY)).toContain("p-mug");
  });

  // BACKLOG-0370: Gift? moved to the cart step and the address step is plain on a gift too.
  it("on a gift, the name keeps its own label", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(fastapi422("name", ONE_LINE));
    cartState.checkout = checkoutState(true);
    await submitCheckout();
    expect(cartState.checkout?.error).toBe("Full name must be one line.");
  });

  it("an order whose consent words were never shown is not sent at all (BACKLOG-0337)", async () => {
    const fetch = vi.fn();
    globalThis.fetch = fetch;
    cartState.checkout = { ...checkoutState(false), emailStep: { ...startExtras().emailStep, state: "failed" } };
    await submitCheckout();
    expect(fetch).not.toHaveBeenCalled();
    expect(cartState.checkout?.error).toMatch(/Reload the page/);
  });

  it("the shown version rides the POST as consent_version", async () => {
    const fetch = vi.fn().mockResolvedValue(fastapi422("line1", ONE_LINE));
    globalThis.fetch = fetch;
    cartState.checkout = checkoutState(false);
    await submitCheckout();
    expect(JSON.parse(fetch.mock.calls[0][1].body as string).consent_version).toBe("checkout-v2");
  });

  it("a 422 naming no visible field falls back to the honest generic line", async () => {
    const detail = [{ loc: ["body"], msg: "Invalid JSON" }];
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ detail }), { status: 422 }));
    cartState.checkout = checkoutState(false);
    await submitCheckout();
    expect(cartState.checkout?.error).toBe(messageForError(null, 422));
  });
});
