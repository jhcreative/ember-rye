import { describe, expect, it } from "vitest";

import { CART_KEY, type CartLine, saveCart } from "./cart-store";
import {
  CARD_LINES,
  CARD_MAX,
  CHECKOUT_GIFT_WORDS,
  CHECKOUT_NOTE_WORDS,
  NOTE_MAX,
  cardCounter,
  cardReady,
  consentProblem,
  consentVersionForBody,
  emailStepFromConfig,
  emailStepNote,
  fitCard,
  giftForBody,
  giftOffered,
  type GiftState,
  lineCount,
  messageForFieldError,
  noteCounter,
  noteForBody,
  startExtras,
} from "./checkout-extras";
import {
  blockedCopy,
  canAdvance,
  doneCopy,
  EMPTY_SHIPPING,
  messageForError,
  type ShippingFields,
  toCheckoutBody,
} from "./checkout-flow";

// BACKLOG-0324 AC-11: the buyer's note in the drawer — the counter, the payload, and where the
// note lives (the checkout's in-memory state, never the cart's storage).

const tea: CartLine = {
  page_id: "p-tea",
  slug: "calm-tea",
  title: "Calm Tea",
  sellable_kind: "service",
  price_cents: 1600,
  price_display: "$16.00",
  variant: [],
  qty: 1,
  max_qty: 10,
};

const body = (note?: string) =>
  toCheckoutBody({
    lines: [tea],
    email: "buyer@example.com",
    shipping: null,
    rememberMe: false,
    note,
  });

describe("checkout-extras: the note's counter", () => {
  it("is hidden until 400 characters, then counts the last 100 down to 0", () => {
    expect(NOTE_MAX).toBe(500);
    expect(noteCounter("")).toBeNull();
    expect(noteCounter("x".repeat(399))).toBeNull();
    expect(noteCounter("x".repeat(400))).toBe("100 left");
    expect(noteCounter("x".repeat(450))).toBe("50 left");
    expect(noteCounter("x".repeat(499))).toBe("1 left");
    expect(noteCounter("x".repeat(500))).toBe("0 left");
  });

  it("never reads a negative number", () => {
    expect(noteCounter("x".repeat(520))).toBe("0 left");
  });

  it("says it in the story's words", () => {
    expect(CHECKOUT_NOTE_WORDS.label).toBe("Note to the shop"); // BACKLOG-0370: no "(optional)"
    expect(CHECKOUT_NOTE_WORDS.placeholder).toBe("Anything we should know?");
    expect(CHECKOUT_NOTE_WORDS.left(7)).toBe("7 left");
  });
});

describe("checkout-extras: the note in the POST", () => {
  it("omits a blank note", () => {
    expect(noteForBody("")).toBeUndefined();
    expect(noteForBody("  \n\t ")).toBeUndefined();
    for (const blank of [undefined, "", "   \n "]) {
      expect("note" in body(blank)).toBe(false);
    }
  });

  it("trims a note and keeps its inner line breaks", () => {
    expect(noteForBody("  leave it with\nthe neighbour \n")).toBe(
      "leave it with\nthe neighbour",
    );
    expect(body("  ring twice  ").note).toBe("ring twice");
  });
});

describe("checkout-extras: where the note lives", () => {
  it("starts empty in every fresh checkout", () => {
    expect(startExtras()).toEqual({
      note: "",
      gift: { offered: false, on: false, message: "", placeholder: "" },
      emailStep: { state: "loading", receiptEmailed: null, consent: null, shownVersion: null },
    });
    expect(startExtras().gift).not.toBe(startExtras().gift);
    expect(startExtras().emailStep).not.toBe(startExtras().emailStep);
    expect(startExtras()).not.toBe(startExtras());
  });

  it("is never part of what the cart persists", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
    const checkout = { ...startExtras(), lines: [tea] };
    checkout.note = "a note the buyer typed";
    saveCart(storage, checkout.lines);
    expect([...store.keys()]).toEqual([CART_KEY]);
    expect(store.get(CART_KEY)).not.toContain("note");
    expect(store.get(CART_KEY)).not.toContain("a note the buyer typed");
  });
});

// BACKLOG-0325 AC-14: the gift in the drawer — when it is offered, what ticking and unticking do
// to the address the buyer typed, the label, the card's counter and its 6-line cap, the forward
// button, the POST, and the ending. Every rule here; the DOM in `cart-checkout-extras.ts`.

const mug: CartLine = {
  ...tea,
  page_id: "p-mug",
  slug: "mug",
  title: "Mug",
  sellable_kind: "physical_good",
};
const own: ShippingFields = {
  name: "Ann Lee",
  line1: "12 Elm St",
  line2: "Apt 4",
  city: "Dayton",
  region: "OH",
  postal_code: "45402",
  country: "US",
};
const gran: ShippingFields = {
  ...EMPTY_SHIPPING,
  name: "Margaret Lee",
  line1: "4 Willow Bend",
  city: "Naples",
  postal_code: "34102",
  country: "US",
};
const gift = (over: Partial<GiftState> = {}): GiftState => ({
  offered: true,
  on: false,
  message: "",
  placeholder: "Add text for hand written note",
  ...over,
});

describe("checkout-extras: when the gift is offered", () => {
  it("only when the shop offers it AND something in the cart ships", () => {
    expect(giftOffered(true, [mug])).toBe(true);
    expect(giftOffered(true, [tea, mug])).toBe(true);
    expect(giftOffered(false, [mug])).toBe(false);
    expect(giftOffered(true, [tea])).toBe(false);
    expect(giftOffered(true, [{ ...mug, unavailable: true }])).toBe(false);
    expect(giftOffered(true, [])).toBe(false);
  });
});

describe("checkout-extras: the labels, the card's counter and its size", () => {
  it("counts down from 200, visible before a character is typed", () => {
    expect(CARD_MAX).toBe(200);
    expect(CARD_LINES).toBe(6);
    expect(cardCounter("")).toBe("200 left");
    expect(cardCounter("x".repeat(57))).toBe("143 left");
    expect(cardCounter("x".repeat(200))).toBe("0 left");
    expect(cardCounter("x".repeat(230))).toBe("0 left");
  });

  it("counts lines, and refuses a 7th line and a 201st character", () => {
    expect(lineCount("")).toBe(1);
    expect(lineCount("Happy birthday, Mum.\nLove,\nAnn")).toBe(3);
    const six = "1\n2\n3\n4\n5\n6";
    expect(fitCard(six)).toBe(six);
    expect(fitCard(`${six}\n`)).toBe(six);
    expect(fitCard(`${six}\n7`)).toBe(six);
    expect(lineCount(fitCard("a\n".repeat(20)))).toBe(6);
    expect(fitCard("x".repeat(201))).toBe("x".repeat(200));
  });

  it("says it in the story's words", () => {
    // BACKLOG-0370 (John): "a third option 'gift?' in label". The placeholder is the shop's.
    expect(CHECKOUT_GIFT_WORDS.toggle).toBe("Gift?");
    expect(CHECKOUT_GIFT_WORDS.cardLabel).toBe("Card message");
    expect(CHECKOUT_GIFT_WORDS.done).toBe("We'll write your card by hand.");
  });
});

describe("checkout-extras: the gift and the forward button", () => {
  const step = (g?: GiftState, lines: CartLine[] = [mug]) =>
    canAdvance("review", {
      email: "a@example.com",
      shipping: gran,
      lines,
      gift: g,
    });

  // BACKLOG-0370: the card moved to the cart step, so its gate did too.
  it("holds Place order on the cart step until a ticked gift has a card", () => {
    expect(cardReady(undefined)).toBe(true);
    expect(cardReady(gift())).toBe(true);
    expect(cardReady(gift({ on: true }))).toBe(false);
    expect(cardReady(gift({ on: true, message: " \n\t " }))).toBe(false);
    expect(cardReady(gift({ on: true, message: "Love, Ann" }))).toBe(true);
    expect(step(undefined)).toBe(true);
    expect(step(gift({ on: true }))).toBe(false);
    expect(step(gift({ on: true, message: "Love, Ann" }))).toBe(true);
    // The address step no longer knows about the gift at all.
    expect(
      canAdvance("shipping", {
        email: "a@example.com",
        shipping: gran,
        lines: [mug],
        gift: gift({ on: true }),
      }),
    ).toBe(true);
  });

  it("drops the gate when the box is not on offer (nothing ships, or the shop is off)", () => {
    expect(step(gift({ on: true }), [tea])).toBe(true);
    expect(step(gift({ on: true, offered: false }))).toBe(true);
  });
});

describe("checkout-extras: the gift in the POST", () => {
  const post = (
    g: GiftState | undefined,
    shipping: ShippingFields | null = gran,
  ) =>
    toCheckoutBody({
      lines: [mug],
      email: "a@example.com",
      shipping,
      rememberMe: false,
      gift: g,
    });

  it("carries the card only while ticked, with a message, on an order that ships", () => {
    expect(giftForBody(undefined)).toBeUndefined();
    expect(giftForBody(gift({ message: "Love, Ann" }))).toBeUndefined();
    expect(giftForBody(gift({ on: true, message: "  " }))).toBeUndefined();
    expect(
      giftForBody(
        gift({ on: true, message: " Happy birthday, Mum.\nLove, Ann \n" }),
      ),
    ).toEqual({
      message: "Happy birthday, Mum.\nLove, Ann",
    });
    const body = post(gift({ on: true, message: "Love, Ann" }));
    expect(body.gift).toEqual({ message: "Love, Ann" });
    expect(body.shipping).toEqual(gran);
    expect(JSON.stringify(body)).not.toContain("Elm St");
    expect("gift" in post(gift({ message: "Love, Ann" }))).toBe(false);
    expect("gift" in post(gift({ on: true, message: "Love, Ann" }), null)).toBe(
      false,
    );
  });
});

describe("checkout-extras: the gift's ending and its refusal", () => {
  const base = {
    error: null,
    totalDisplay: "$38.00",
    number: "5E442B70",
    shippingName: "Margaret Lee",
    email: "ann@example.com",
    paidLine: "Thanks for shopping with us.",
  };

  it("never thanks the buyer by the recipient's name, and promises the card once paid", () => {
    const paid = doneCopy({ ...base, paidState: "paid", gift: true });
    expect(paid.header).toBe("Thank you");
    expect(paid.notes[0]).toBe("We'll write your card by hand.");
    expect(JSON.stringify(paid)).not.toContain("Margaret");
    const held = doneCopy({ ...base, paidState: "unpaid", gift: true });
    expect(held.header).toBe("Thank you");
    expect(held.notes).not.toContain("We'll write your card by hand.");
    expect(doneCopy({ ...base, paidState: "paid" }).header).toBe(
      "Thank you, Margaret",
    );
    expect(
      blockedCopy({ shippingName: "Margaret Lee", error: null, gift: true })
        .header,
    ).toBe("Hang on");
  });

  it("names the server's refusal of a gift it did not offer", () => {
    expect(messageForError("GIFT_NOT_OFFERED", 409)).toBe(
      "This shop isn't offering a gift card on this order.",
    );
  });
});

// BACKLOG-0331: a ship-to field the server refused is named to the buyer, never a bare
// "could not complete" (DOD-5). Keys and messages are FastAPI's 422, as `fieldErrorsFrom` maps it.
describe("messageForFieldError", () => {
  it("names the refused field with the server's reason", () => {
    expect(
      messageForFieldError({ line1: "Value error, must be one line" }, false),
    ).toBe("Address must be one line.");
    expect(
      messageForFieldError({ name: "Value error, is required" }, false),
    ).toBe("Full name is required.");
  });

  it("keeps the address labels plain on a gift (BACKLOG-0370: no recipient relabel)", () => {
    expect(
      messageForFieldError({ name: "Value error, must be one line" }, true),
    ).toBe("Full name must be one line.");
  });

  it("re-says a length refusal with its number", () => {
    expect(
      messageForFieldError(
        { postal_code: "String should have at most 40 characters" },
        false,
      ),
    ).toBe("Postcode must be 40 characters or fewer.");
  });

  it("names the card only on a gift, and falls back when no visible field is named", () => {
    expect(
      messageForFieldError(
        { message: "Value error, must be 6 lines or fewer" },
        true,
      ),
    ).toBe(`${CHECKOUT_GIFT_WORDS.cardLabel} must be 6 lines or fewer.`);
    expect(
      messageForFieldError({ city: "Input should be a valid string" }, false),
    ).toBe("Check City.");
    expect(
      messageForFieldError(
        { lines: "List should have at least 1 item" },
        false,
      ),
    ).toBeNull();
    expect(messageForFieldError({}, false)).toBeNull();
    expect(messageForFieldError(undefined, false)).toBeNull();
  });
});

// 0369's cold review, N6: the Workbench's placeholder hint mirrors the server's default; one
// string, pinned here so the two can't drift.
describe("the gift placeholder default", () => {
  it("is the same words on the Workbench and the server", async () => {
    const { readFileSync } = await import("node:fs");
    const { ORDERS_WORDS } = await import("./orders-words");
    const py = readFileSync(new URL("../backend/shop_words.py", import.meta.url), "utf8");
    expect(py).toContain(`GIFT_PLACEHOLDER_DEFAULT = "${ORDERS_WORDS.giftPlaceholderDefault}"`);
  });
});


// ── BACKLOG-0337 and Lisa's email-step lines (2026-12-01) ──────────────────────────────────
describe("the email step's line", () => {
  it("promises a receipt only when the config says one is emailed", () => {
    expect(emailStepNote(true, true)).toBe(
      "This is where your receipt goes. We ask for an address on the next step.",
    );
    expect(emailStepNote(false, true)).toBe("This is where your receipt goes. Nothing else is needed.");
  });
  it("without a receipt, says what the address is for", () => {
    expect(emailStepNote(true, false)).toBe(
      "We use this to find your order. We ask for an address on the next step.",
    );
    expect(emailStepNote(false, false)).toBe("We use this to find your order. No address is needed.");
  });
  it("a failed or unloaded config takes the no-receipt lines", () => {
    expect(emailStepNote(false, null)).toBe(emailStepNote(false, false));
    expect(emailStepNote(true, null)).toBe(emailStepNote(true, false));
  });
});

describe("the checkout consent (BACKLOG-0337)", () => {
  const CONFIG = {
    provider: "authnet",
    receipt_emailed: false,
    consent: { version: "checkout-sandbox-v1", text: "I understand my email is used for my order." },
  };

  it("reads the receipt flag and the consent words from the payments config", () => {
    expect(emailStepFromConfig(true, CONFIG)).toEqual({
      state: "ready",
      receiptEmailed: false,
      consent: CONFIG.consent,
    });
  });

  it("a failed config, or a malformed consent, carries no words", () => {
    expect(emailStepFromConfig(false, null)).toEqual({ state: "failed", receiptEmailed: null, consent: null });
    expect(emailStepFromConfig(true, { consent: { version: "v", text: "  " } }).consent).toBeNull();
    expect(emailStepFromConfig(true, { consent: { version: 3, text: "x" } }).consent).toBeNull();
  });

  it("the POST claims a version only once the words were shown", () => {
    const ready = { ...emailStepFromConfig(true, CONFIG), shownVersion: null };
    expect(consentVersionForBody(ready)).toBeUndefined(); // loaded, never rendered
    expect(consentVersionForBody({ ...ready, shownVersion: "checkout-sandbox-v1" })).toBe(
      "checkout-sandbox-v1",
    );
    // A version that is not the one loaded is never sent.
    expect(consentVersionForBody({ ...ready, shownVersion: "checkout-v1" })).toBeUndefined();
    const failed = { ...emailStepFromConfig(false, null), shownVersion: null };
    expect(consentVersionForBody(failed)).toBeUndefined();
    expect(consentVersionForBody(undefined)).toBeUndefined();
  });
});

describe("an order is never sent without the consent words the page meant to show (ecom22: a missing version is no consent)", () => {
  const consent = { version: "checkout-v2", text: "words" };
  it("refuses while the words are unseen, failed or absent, and says what to do", () => {
    const failed = { state: "failed" as const, receiptEmailed: null, consent: null, shownVersion: null };
    expect(consentProblem(failed)).toMatch(/Reload the page/);
    expect(consentProblem(failed)).not.toMatch(/[\u2013\u2014]/);
    expect(consentProblem({ state: "ready", receiptEmailed: true, consent, shownVersion: null })).not.toBeNull();
    expect(consentProblem(undefined)).not.toBeNull();
  });
  it("lets the order through once the words were shown", () => {
    expect(consentProblem({ state: "ready", receiptEmailed: true, consent, shownVersion: "checkout-v2" })).toBeNull();
  });
});
