import { describe, expect, it } from "vitest";

import type { CartLine } from "./cart-store";
import {
  doneCopy,
  EMPTY_SHIPPING,
  canAdvance,
  destinationFor,
  greetingFor,
  messageForPaymentError,
  payFailureIsRetryable,
  isEmailShaped,
  messageForError,
  missingShippingFields,
  needsShipping,
  nextStep,
  previousStep,
  forwardLabelFor,
  releaseKeepsPayment,
  stepsFor,
  toCheckoutBody,
  blockedCopy,
  CARD_FORM_UNAVAILABLE,
  type CheckoutStep,
} from "./checkout-flow";

const shirt: CartLine = {
  page_id: "p-shirt",
  slug: "ember-tee",
  title: "Ember & Rye tee",
  sellable_kind: "physical_good",
  price_cents: 2800,
  price_display: "$28.00",
  variant: [{ key: "Size", value: "Small" }],
  qty: 2,
  max_qty: 10,
};

const seat: CartLine = {
  page_id: "p-trio",
  slug: "marcus-bell-trio",
  title: "Marcus Bell Trio",
  sellable_kind: "event",
  price_cents: 3500,
  price_display: "$35.00",
  variant: [],
  qty: 2,
  max_qty: 50,
};

const ADDRESS = {
  name: "John Hiemstra",
  line1: "84 Bellows Street",
  line2: "",
  city: "Northampton",
  region: "MA",
  postal_code: "01060",
  country: "US",
};

describe("the two buy verbs go to different places — AC-M3d.01/.02", () => {
  it("sends Buy Now to checkout", () => {
    expect(destinationFor("buy")).toBe("checkout");
  });

  it("leaves Add to Cart on the basket", () => {
    expect(destinationFor("add")).toBe("cart");
  });

  // The assertion that would have caught the real defect: both verbs were `"cart"` from M3a
  // until 2026-08-01, so testing either one alone would have passed throughout. What matters
  // is that they DIFFER — that is the whole reason Buy Now exists as a second control.
  it("never resolves both verbs to the same view", () => {
    expect(destinationFor("buy")).not.toBe(destinationFor("add"));
  });
});

describe("shipping is asked for only when something is shipped", () => {
  it("skips the step entirely for services and events — AC-M3b.02", () => {
    expect(needsShipping([seat])).toBe(false);
    expect(stepsFor([seat])).toEqual(["email", "review", "payment", "done"]);
    expect(nextStep("email", [seat])).toBe("review");
  });

  it("asks when a physical good is present", () => {
    expect(needsShipping([seat, shirt])).toBe(true);
    expect(stepsFor([seat, shirt])).toEqual([
      "email",
      "shipping",
      "review",
      "payment",
      "done",
    ]);
    expect(nextStep("email", [seat, shirt])).toBe("shipping");
  });

  it("does not ask for an address for a physical line that is no longer available", () => {
    // The line is still shown (never silently dropped), but it is not going to be sold,
    // so it must not conjure an address field the sale does not need.
    expect(needsShipping([{ ...shirt, unavailable: true }, seat])).toBe(false);
  });

  it("goes back the way it came, and stops at the first step", () => {
    expect(previousStep("review", [seat, shirt])).toBe("shipping");
    expect(previousStep("review", [seat])).toBe("email");
    expect(previousStep("email", [seat])).toBeNull();
  });
});

describe("advancing", () => {
  it("needs an address-shaped email and nothing else — AC-M3b.01", () => {
    const lines = [seat];
    expect(
      canAdvance("email", { email: "", shipping: EMPTY_SHIPPING, lines }),
    ).toBe(false);
    expect(
      canAdvance("email", {
        email: "not-an-address",
        shipping: EMPTY_SHIPPING,
        lines,
      }),
    ).toBe(false);
    expect(
      canAdvance("email", {
        email: "buyer@example.com",
        shipping: EMPTY_SHIPPING,
        lines,
      }),
    ).toBe(true);
  });

  it("accepts an ordinary address and rejects the obviously-not-one", () => {
    expect(isEmailShaped("buyer@example.com")).toBe(true);
    expect(isEmailShaped(" buyer@example.co.uk ")).toBe(true);
    expect(isEmailShaped("buyer@example")).toBe(false);
    expect(isEmailShaped("buyer@@example.com")).toBe(false);
    expect(isEmailShaped("buy er@example.com")).toBe(false);
    expect(isEmailShaped("@example.com")).toBe(false);
  });

  it("names exactly the missing shipping fields, and never demands line2 or region", () => {
    expect(missingShippingFields(ADDRESS)).toEqual([]);
    expect(
      missingShippingFields({ ...ADDRESS, line2: "", region: "" }),
    ).toEqual([]);
    expect(
      missingShippingFields({ ...ADDRESS, city: "", postal_code: " " }),
    ).toEqual(["city", "postal_code"]);
  });

  it("will not submit a cart with nothing sellable left in it", () => {
    expect(
      canAdvance("review", {
        email: "buyer@example.com",
        shipping: ADDRESS,
        lines: [{ ...shirt, unavailable: true }],
      }),
    ).toBe(false);
  });
});

describe("CONSENT_VERSION_UNKNOWN (ecom22, BACKLOG-0574)", () => {
  it("names what to do, says nothing was charged, and carries no dash", () => {
    const m = messageForError("CONSENT_VERSION_UNKNOWN", 400);
    expect(m).toContain("Reload the page");
    expect(m).toContain("Nothing was charged");
    expect(m).not.toMatch(/[\u2013\u2014]/);
  });
});

describe("the POST body", () => {
  it("carries references and quantities, and NO money — AC-M3b.08", () => {
    const body = toCheckoutBody({
      lines: [shirt, seat],
      email: "  buyer@example.com  ",
      shipping: ADDRESS,
      rememberMe: false,
    });
    expect(body.email).toBe("buyer@example.com");
    expect(body.lines).toEqual([
      {
        page_id: "p-shirt",
        quantity: 2,
        variant: [{ key: "Size", value: "Small" }],
      },
      { page_id: "p-trio", quantity: 2, variant: [] },
    ]);
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("price");
    expect(serialized).not.toContain("2800");
    expect(serialized).not.toContain("total");
  });

  it("carries the consent version the email step showed, and none otherwise (BACKLOG-0337)", () => {
    const base = { lines: [seat], email: "b@example.com", shipping: null, rememberMe: false };
    const consent = { version: "checkout-v2", text: "words" };
    const shown = { state: "ready" as const, receiptEmailed: true, consent, shownVersion: "checkout-v2" };
    expect(toCheckoutBody({ ...base, emailStep: shown }).consent_version).toBe("checkout-v2");
    expect(toCheckoutBody({ ...base, emailStep: { ...shown, shownVersion: null } })).not.toHaveProperty(
      "consent_version",
    );
    const failed = { state: "failed" as const, receiptEmailed: null, consent: null, shownVersion: null };
    expect(toCheckoutBody({ ...base, emailStep: failed })).not.toHaveProperty("consent_version");
    expect(toCheckoutBody(base)).not.toHaveProperty("consent_version");
  });

  it("omits shipping entirely when the cart needs none", () => {
    const body = toCheckoutBody({
      lines: [seat],
      email: "buyer@example.com",
      shipping: null,
      rememberMe: false,
    });
    expect("shipping" in body).toBe(false);
  });

  it("drops an unavailable line rather than failing the whole order", () => {
    const body = toCheckoutBody({
      lines: [{ ...shirt, unavailable: true }, seat],
      email: "buyer@example.com",
      shipping: null,
      rememberMe: false,
    });
    expect(body.lines).toHaveLength(1);
    expect(body.lines[0].page_id).toBe("p-trio");
  });

  it("passes the consent answer through verbatim — never a default of true", () => {
    const denied = toCheckoutBody({
      lines: [seat],
      email: "buyer@example.com",
      shipping: null,
      rememberMe: false,
    });
    expect(denied.remember_me).toBe(false);

    const granted = toCheckoutBody({
      lines: [seat],
      email: "buyer@example.com",
      shipping: null,
      rememberMe: true,
    });
    expect(granted.remember_me).toBe(true);
  });
});

describe("the coupon code travels only when typed — ecom08", () => {
  const base = {
    lines: [seat],
    email: "a@b.co",
    shipping: null,
    rememberMe: false,
  };
  it("is absent when blank or whitespace", () => {
    expect(toCheckoutBody(base)).not.toHaveProperty("coupon_code");
    expect(toCheckoutBody({ ...base, couponCode: "   " })).not.toHaveProperty(
      "coupon_code",
    );
  });
  it("is sent trimmed when present — the server does the upper-casing", () => {
    expect(toCheckoutBody({ ...base, couponCode: " family2025 " })).toMatchObject({
      coupon_code: "family2025",
    });
  });
});

describe("failures say what happened and what to do", () => {
  it("names a refused coupon and a shop with no shipping table", () => {
    expect(messageForError("COUPON_INVALID", 409)).toContain("code");
    expect(messageForError("SHIPPING_NOT_CONFIGURED", 409)).toContain(
      "not finished setting up",
    );
  });

  it("maps every backend outcome to a sentence a buyer can act on — DOD-5", () => {
    expect(messageForError("SELLABLE_UNAVAILABLE", 409)).toContain("sold out");
    expect(messageForError("SHIPPING_REQUIRED", 422)).toContain(
      "shipping address",
    );
    expect(messageForError("EMAIL_LIST_NOT_CONFIGURED", 409)).toContain(
      "Nothing was charged",
    );
    expect(messageForError(null, 429)).toContain("Give it a minute");
    expect(messageForError(null, 0)).toContain("could not reach");
  });

  it("is honest about an unknown failure rather than guessing", () => {
    const message = messageForError("SOMETHING_NEW", 500);
    expect(message).toContain("could not complete");
    expect(message).toContain("Nothing was charged");
  });
});

describe("the greeting", () => {
  it("uses the FIRST name — 'Hey, John.', not a shipping label", () => {
    expect(greetingFor("John Hiemstra")).toBe("John");
    expect(greetingFor("  John   Hiemstra ")).toBe("John");
    expect(greetingFor("Prince")).toBe("Prince");
  });

  it("greets nobody rather than greeting an empty string", () => {
    expect(greetingFor(null)).toBeNull();
    expect(greetingFor("   ")).toBeNull();
  });
});

describe("the payment step", () => {
  it("sits between review and done for every cart — M4", () => {
    // Recorded first, paid second: only an order that exists can be paid for.
    expect(stepsFor([seat])).toContain("payment");
    expect(stepsFor([seat, shirt]).indexOf("payment")).toBe(
      stepsFor([seat, shirt]).indexOf("review") + 1,
    );
  });

  it("has no Continue of its own", () => {
    // The buyer acts inside the processor's iframe; there is nothing for a button of ours
    // to advance, and one that looked live would be a lie about who is in control.
    expect(
      canAdvance("payment", {
        email: "buyer@example.com",
        shipping: ADDRESS,
        lines: [seat],
      }),
    ).toBe(false);
  });
});

describe("a payment that cannot start says what it means for the ORDER", () => {
  it("never says nothing-was-charged alone, because the order is already recorded", () => {
    // By the time any of these can happen the order exists. "Nothing was charged" without
    // "your order is recorded" would read as though the whole thing failed.
    for (const code of [
      "PAYMENTS_NOT_CONFIGURED",
      "PAYMENTS_REQUIRE_PUBLIC_HTTPS",
      null,
    ]) {
      expect(messageForPaymentError(code, 503)).toMatch(
        /order is (recorded|saved)/i,
      );
    }
  });

  it("tells a buyer whose hold expired to start again, not to wait", () => {
    expect(messageForPaymentError("TRANSACTION_EXPIRED", 409)).toMatch(
      /add your items again/i,
    );
  });

  it("is honest about an unreachable shop without blaming the card", () => {
    const message = messageForPaymentError(null, 0);
    expect(message).toMatch(/could not reach/i);
    expect(message).toMatch(/order is saved/i);
  });

  // AC-M5.10 — a decline is legible and blameless.
  it("says a decline happened, that the order survives, and what to do next", () => {
    const message = messageForPaymentError("PAYMENT_DECLINED", 402);
    expect(message).toMatch(/declined/i);
    expect(message).toMatch(/still held/i);
    expect(message).toMatch(/another card/i);
    // The processor's own text reads like an accusation and is written for merchants. Ours
    // never implies the buyer did something wrong.
    expect(message).not.toMatch(/invalid|refused|failed|error|fraud/i);
  });

  // A confirmed amount that disagrees is NOT a decline, and must never be worded as one:
  // the card may well have been charged, and "declined" would send the buyer to their bank
  // with the wrong story (AC-M5.02).
  it("does not call an amount mismatch a decline", () => {
    const message = messageForPaymentError("PAYMENT_AMOUNT_MISMATCH", 409);
    expect(message).not.toMatch(/declined/i);
    expect(message).toMatch(/not completed the order/i);
    expect(message).toMatch(/contact the shop/i);
  });
});

// DOD-3 M-2 — `/pay` refuses at once (409 PAYMENT_IN_PROGRESS) when another attempt on the
// same order holds the lock, instead of parking on it with a pooled connection.
describe("a payment already in progress", () => {
  it("says so, and warns against paying twice instead of claiming nothing was charged", () => {
    const message = messageForPaymentError("PAYMENT_IN_PROGRESS", 409);
    expect(message).toMatch(/already in progress/i);
    expect(message).toMatch(/charged twice/i);
    expect(message).not.toMatch(/nothing has been charged/i);
  });

  it("leaves the card form up, as a decline does; other refusals end the attempt", () => {
    expect(payFailureIsRetryable("PAYMENT_IN_PROGRESS", 409)).toBe(true);
    expect(payFailureIsRetryable("PAYMENT_DECLINED", 402)).toBe(true);
    expect(payFailureIsRetryable("TRANSACTION_NOT_PAYABLE", 409)).toBe(false);
    expect(payFailureIsRetryable("PAYMENT_AMOUNT_MISMATCH", 409)).toBe(false);
  });
});

// ── Back from payment (2026-08-03; BACKLOG-0369) ────────────────────────────────────────
//
// 2026-08-03 found "Back to your order" rendering an EMPTY cart (Subtotal $0.00) and answered with
// a read-only recorded review. John found that review half-made (0369), so Back now hands the cart
// its lines again and releases the hold; these pin the pure half of that.

describe("going back from payment", () => {
  const PHYSICAL: CartLine[] = [
    {
      page_id: "p1",
      title: "Coupe Glasses, Pair",
      slug: "coupe-glasses",
      sellable_kind: "physical_good",
      price_cents: 3400,
      price_display: "$34.00",
      variant: [],
      qty: 1,
      max_qty: 10,
    },
  ];

  // BACKLOG-0369: Back from payment returns to the cart's own review step; the recorded review
  // (and "Continue to payment") are gone.
  it("steps back from payment to the review step, through the ordinary sequence", () => {
    expect(previousStep("payment", PHYSICAL)).toBe("review");
    expect(previousStep("payment", [])).toBe("review");
  });

  it("labels the review step Place order, always", () => {
    expect(forwardLabelFor("review", false)).toBe("Place order");
    expect(forwardLabelFor("email", false)).toBe("Continue");
    expect(forwardLabelFor("review", true)).toBe("Placing your order…");
  });

  it("keeps the buyer on the card form only for a charge in flight or a paid order", () => {
    expect(releaseKeepsPayment("PAYMENT_IN_PROGRESS")).toBe(true);
    expect(releaseKeepsPayment("TRANSACTION_NOT_PAYABLE")).toBe(true);
    expect(releaseKeepsPayment(null)).toBe(false); // never arrived: the hold lapses by itself
    expect(releaseKeepsPayment("NOT_FOUND")).toBe(false);
    expect(releaseKeepsPayment("RATE_LIMITED")).toBe(false);
  });

  // The cold review's S1: a refused release must not say "Nothing was charged" — for a paid order,
  // or a charge running in another tab, that is the one thing that may be untrue.
  it("says the truth when the release is refused", () => {
    for (const code of ["PAYMENT_IN_PROGRESS", "TRANSACTION_NOT_PAYABLE"]) {
      expect(releaseKeepsPayment(code)).toBe(true);
      expect(messageForPaymentError(code, 409)).not.toMatch(/nothing (was|has been) charged/i);
    }
  });

  it("still refuses an empty review", () => {
    const state = { email: "b@example.com", shipping: EMPTY_SHIPPING, lines: [] };
    expect(canAdvance("review", state)).toBe(false);
  });
});

describe("the BLOCKED ending — BACKLOG-0183: payment could not start", () => {
  it("says Hang on with the first name, the failure first, what is still true, and offers the retry — never Thank you or an order number", () => {
    const copy = blockedCopy({ shippingName: "John Hiemstra", error: null });
    expect(copy.header).toBe("Hang on, John");
    expect(copy.line1).toBe(CARD_FORM_UNAVAILABLE);
    expect(copy.line1).toMatch(/nothing was charged/);
    expect(copy.line1).not.toMatch(/try again in a moment|reach the shop/);
    expect(copy.note).toBe("Your order is held for 30 minutes. Nothing has been charged.");
    expect(copy.action).toBe("Try again");
    expect(JSON.stringify(copy)).not.toMatch(/Thank you|order is in|Order number/);
  });
  it("falls back to a plain Hang on with no name, and carries the server's reason when there is one", () => {
    expect(blockedCopy({ shippingName: "", error: null }).header).toBe("Hang on");
    expect(blockedCopy({ shippingName: "", error: "This shop cannot take card payments yet. Your order is recorded and nothing has been charged." }).line1).toMatch(/cannot take card payments yet/);
  });
  it("is a step of its own, not `done`", () => {
    const step: CheckoutStep = "blocked";
    expect(step).not.toBe("done");
  });
});

describe("the post-purchase drawer copy — BACKLOG-0176 / BACKLOG-0180", () => {
  // The MERCHANT's line arrives on the checkout response (BACKLOG-0180); the module holds no
  // paid line of its own any more. This is Rockstar's — verbatim, from its commerce config
  // (John, 2026-09-21: two paragraphs, authored with a blank line between them).
  const PAID_LINE =
    "We just emailed your receipt!\n\n" +
    "If you are a new customer, you'll get a second email inviting you to join our VIP list " +
    "for customers only.";
  const base = { totalDisplay: "$75.00", number: "1D4CFD26", shippingName: "Heather Reilly", email: "h@example.com", paidLine: PAID_LINE };
  it("AC-0176.1/.2 — paid: first name, total + number together, the merchant's paragraphs as blocks, then the email on its own line without parentheses", () => {
    const c = doneCopy({ ...base, paidState: "paid", error: null });
    expect(c.header).toBe("Thank you, Heather");
    // BACKLOG-0592: a colon, not a dash (PQ-34); every state's copy carries no em or en dash.
    expect(c.line1).toBe("Your order is in: $75.00, order 1D4CFD26.");
    for (const state of [{ paidState: "paid" as const, error: null }, { paidState: "unpaid" as const, error: null }, { paidState: "unpaid" as const, error: "That card was declined." }]) {
      expect(JSON.stringify(doneCopy({ ...base, ...state }))).not.toMatch(/[\u2013\u2014]/);
    }
    expect(c.notes).toEqual([
      "We just emailed your receipt!",
      "If you are a new customer, you'll get a second email inviting you to join our VIP list for customers only.",
      "Sending to h@example.com",
    ]);
    expect(c.notes.join(" ")).not.toMatch(/[()]/);
  });
  it("falls back to a plain Thank you with no name, and no echo with no email", () => {
    const c = doneCopy({ ...base, shippingName: "  ", email: "", paidState: "paid", error: null });
    expect(c.header).toBe("Thank you");
    expect(c.notes).toEqual([
      "We just emailed your receipt!",
      "If you are a new customer, you'll get a second email inviting you to join our VIP list for customers only.",
    ]);
  });
  it("AC-0180.2 — a merchant's line renders verbatim in the PAID ending only; the module contributes no brand noun", () => {
    const neutral = "We just emailed your receipt.";
    expect(doneCopy({ ...base, paidLine: neutral, email: "", paidState: "paid", error: null }).notes).toEqual([neutral]);
    expect(doneCopy({ ...base, paidLine: neutral, paidState: "refused", error: "Card declined." }).notes.join(" ")).not.toContain(neutral);
    expect(doneCopy({ ...base, paidLine: neutral, paidState: "unpaid", error: null }).notes.join(" ")).not.toContain(neutral);
    // Nothing the module adds around the line names a merchant.
    const around = doneCopy({ ...base, paidLine: "X", paidState: "paid", error: null }).notes.join(" ").replace("X", "");
    expect(around).not.toMatch(/Rockstar/);
  });
  it("a single-paragraph merchant line is one block; stray whitespace inside a paragraph collapses", () => {
    const c = doneCopy({ ...base, paidLine: "  One line,\n  wrapped by the editor.  ", email: "", paidState: "paid", error: null });
    expect(c.notes).toEqual(["One line, wrapped by the editor."]);
  });
  it("BACKLOG-0314 — with no sending key the paid ending claims no email; with one it says the send is under way", () => {
    const noKey = doneCopy({ ...base, paidLine: "Keep your order number.", receiptEmailed: false, paidState: "paid", error: null });
    expect(noKey.notes).toEqual(["Keep your order number."]);
    expect(noKey.notes.join(" ")).not.toMatch(/mail/i);
    expect(doneCopy({ ...base, receiptEmailed: true, paidState: "paid", error: null }).notes).toContain("Sending to h@example.com");
  });
  it("BACKLOG-0335 — with a key, the module's own line claims a send in progress, never a delivery: the send runs after this renders", () => {
    const c = doneCopy({ ...base, paidLine: "Keep your order number.", receiptEmailed: true, paidState: "paid", error: null });
    expect(c.notes).toEqual(["Keep your order number.", "Sending to h@example.com"]);
    expect(c.notes.join(" ")).not.toMatch(/emailed|Mailed to/i);
  });
  it("AC-0176.3 — refused keeps the gateway's words and says nothing was charged; held is unchanged", () => {
    expect(doneCopy({ ...base, paidState: "refused", error: "Card declined." }).notes).toEqual([
      "Card declined. Nothing was charged. Try another card.",
    ]);
    expect(doneCopy({ ...base, paidState: "unpaid", error: null }).notes).toEqual([
      "It is held for 30 minutes. Nothing has been charged yet.",
    ]);
  });
});
