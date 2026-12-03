import { describe, expect, it } from "vitest";

import {
  CARD_FIELD_MAX_LENGTH,
  KNOWN_PROVIDERS,
  canMount,
  cardFieldProblem,
  digitsOnly,
  formatCardNumber,
  luhnValid,
  isKnownProvider,
  isProviderConfigFailure,
  observedScriptOrigins,
  scriptElementId,
  testModeNotice,
  tokenFromProviderResponse,
  type PaymentConfig,
} from "./payment-mount";

const authnetConfig: PaymentConfig = {
  provider: "authnet",
  script_url: "https://jstest.authorize.net/v3/AcceptUI.js",
  values: { apiLoginId: "abc", clientKey: "def", environment: "sandbox" },
};

describe("which shops can mount a payment form (AC-M5.08)", () => {
  it("mounts a configured, known provider", () => {
    expect(canMount(authnetConfig)).toBe(true);
  });

  it("refuses a shop with no config at all", () => {
    expect(canMount(null)).toBe(false);
  });

  // A shop can answer the config route and still not be mountable. Refusing before anything
  // renders is what keeps the buyer on the honest sentence rather than on a payment step
  // that comes up and then dies.
  it("refuses an unbuilt provider even when the config looks complete", () => {
    expect(canMount({ ...authnetConfig, provider: "worldpay" })).toBe(false);
  });

  it("refuses a non-https script url", () => {
    expect(
      canMount({
        ...authnetConfig,
        script_url: "http://jstest.authorize.net/v3/AcceptUI.js",
      }),
    ).toBe(false);
    expect(canMount({ ...authnetConfig, script_url: "" })).toBe(false);
  });

  it("knows exactly the three processors the protocol contracts for (AC-M5.04)", () => {
    expect([...KNOWN_PROVIDERS]).toEqual(["authnet", "square", "stripe"]);
    expect(isKnownProvider("stripe")).toBe(true);
    expect(isKnownProvider("paypal")).toBe(false);
  });
});

describe("the script tag id is stable per provider (the re-mount trap)", () => {
  // The mount runs again on EVERY renderDrawer(), because anything inside the
  // dangerouslySetInnerHTML container is one React re-sync from being replaced. A
  // non-deterministic id would append a second <script> on every render.
  it("is deterministic across calls", () => {
    expect(scriptElementId("authnet")).toBe(scriptElementId("authnet"));
  });

  it("differs per provider, so switching processor cannot reuse a stale tag", () => {
    expect(scriptElementId("authnet")).not.toBe(scriptElementId("square"));
  });
});

describe("every processor's token collapses to the protocol's ONE field", () => {
  // Accept UI's two-field quirk is the reason this seam exists. The Python adapter splits
  // on `|`; this is the only place in the frontend that knows that.
  it("joins Accept UI's descriptor and value with a pipe", () => {
    expect(
      tokenFromProviderResponse("authnet", {
        opaqueData: {
          dataDescriptor: "COMMON.ACCEPT.INAPP.PAYMENT",
          dataValue: "abc123",
        },
      }),
    ).toBe("COMMON.ACCEPT.INAPP.PAYMENT|abc123");
  });

  it("accepts the pair un-nested too, since the SDK has shipped both shapes", () => {
    expect(
      tokenFromProviderResponse("authnet", {
        dataDescriptor: "COMMON.ACCEPT.INAPP.PAYMENT",
        dataValue: "abc123",
      }),
    ).toBe("COMMON.ACCEPT.INAPP.PAYMENT|abc123");
  });

  it("takes Square's token", () => {
    expect(
      tokenFromProviderResponse("square", { status: "OK", token: "cnon:abc" }),
    ).toBe("cnon:abc");
  });

  it("takes Stripe's payment method id, nested or flat", () => {
    expect(
      tokenFromProviderResponse("stripe", { paymentMethod: { id: "pm_123" } }),
    ).toBe("pm_123");
    expect(tokenFromProviderResponse("stripe", { id: "pm_123" })).toBe(
      "pm_123",
    );
  });
});

describe("a malformed SDK response never becomes a charge attempt", () => {
  // "undefined|undefined" reaching the charge route would be a request that cannot succeed
  // and an error the buyer cannot act on. Null here becomes the honest failure path.
  it("refuses a half-present Accept UI pair", () => {
    expect(
      tokenFromProviderResponse("authnet", {
        opaqueData: { dataDescriptor: "X" },
      }),
    ).toBeNull();
    expect(
      tokenFromProviderResponse("authnet", {
        opaqueData: { dataDescriptor: "X", dataValue: "" },
      }),
    ).toBeNull();
  });

  // The separator must stay unambiguous: the adapter splits on the FIRST pipe, so a
  // descriptor containing one would silently hand the processor a truncated value.
  it("refuses a descriptor containing the separator", () => {
    expect(
      tokenFromProviderResponse("authnet", {
        opaqueData: { dataDescriptor: "A|B", dataValue: "abc" },
      }),
    ).toBeNull();
  });

  it("refuses a Square tokenize that did not succeed", () => {
    expect(
      tokenFromProviderResponse("square", {
        status: "ERROR",
        token: "cnon:abc",
      }),
    ).toBeNull();
    expect(tokenFromProviderResponse("square", { status: "OK" })).toBeNull();
  });

  it("refuses a Stripe response with no id", () => {
    expect(
      tokenFromProviderResponse("stripe", { paymentMethod: {} }),
    ).toBeNull();
  });

  it("refuses junk, for every provider", () => {
    for (const provider of KNOWN_PROVIDERS) {
      expect(tokenFromProviderResponse(provider, null)).toBeNull();
      expect(tokenFromProviderResponse(provider, "a string")).toBeNull();
      expect(tokenFromProviderResponse(provider, {})).toBeNull();
    }
  });

  it("refuses a provider it does not know, however well-formed the payload", () => {
    expect(
      tokenFromProviderResponse("paypal", { token: "tok_123" }),
    ).toBeNull();
  });
});

describe("a misconfigured shop is not blamed on the buyer's card", () => {
  // Found live 2026-08-02: a public client key that did not belong to the configured API
  // login id produced E_WC_21, and the buyer was told to check their card. They would have
  // retyped it, tried a second card, and none of it could have worked.
  it("recognises the measured authentication failure", () => {
    expect(
      isProviderConfigFailure({
        messages: {
          resultCode: "Error",
          message: [
            {
              code: "E_WC_21",
              text: "User authentication failed due to invalid authentication values.",
            },
          ],
        },
      }),
    ).toBe(true);
  });

  // Found filming DEMO-03 2026-10-02 (BACKLOG-0321): on a plain-http instance Accept.js
  // refuses to tokenise with E_WC_02, and the buyer was told to check a card that was fine.
  it("recognises the measured plain-http refusal", () => {
    expect(
      isProviderConfigFailure({
        messages: {
          message: [{ code: "E_WC_02", text: "A HTTPS connection is required." }],
        },
      }),
    ).toBe(true);
  });

  // The safe default is the RETRYABLE wording: an unrecognised failure might genuinely be a
  // mistyped card, and telling that buyer to give up on a working shop is the worse error.
  it("treats anything unrecognised as retryable rather than guessing", () => {
    expect(
      isProviderConfigFailure({
        messages: {
          resultCode: "Error",
          message: [{ code: "E_WC_05", text: "..." }],
        },
      }),
    ).toBe(false);
    expect(isProviderConfigFailure({ messages: { resultCode: "Ok" } })).toBe(
      false,
    );
  });

  it("never throws on a shape it did not expect", () => {
    for (const junk of [
      null,
      undefined,
      "x",
      1,
      {},
      { messages: {} },
      { messages: { message: "no" } },
    ]) {
      expect(isProviderConfigFailure(junk)).toBe(false);
    }
  });
});

describe("the payment surface's script inventory (AC-M5.07)", () => {
  const fakeDoc = (srcs: string[]) =>
    ({
      baseURI: "https://shop.example.com/shop/thing",
      querySelectorAll: () => srcs.map((s) => ({ getAttribute: () => s })),
    }) as unknown as Document;
  const fakePerf = (names: string[]) =>
    ({
      getEntriesByType: () =>
        names.map((name) => ({ name, initiatorType: "script" })),
    }) as unknown as Performance;

  it("collapses script tags to their ORIGINS, deduped and sorted", () => {
    expect(
      observedScriptOrigins(
        fakeDoc([
          "https://jstest.authorize.net/v1/Accept.js",
          "https://jstest.authorize.net/v1/other.js",
        ]),
        fakePerf([]),
      ),
    ).toEqual(["https://jstest.authorize.net"]);
  });

  // The interesting case: a script the page did not ship, injected later by another script.
  // `document.scripts` may miss it; the resource timeline does not.
  it("sees an origin that only the performance timeline knows about", () => {
    expect(
      observedScriptOrigins(
        fakeDoc([]),
        fakePerf(["https://evil.example.com/skim.js"]),
      ),
    ).toEqual(["https://evil.example.com"]);
  });

  it("resolves a relative src against the page, so same-origin reads as our own", () => {
    expect(
      observedScriptOrigins(fakeDoc(["/assets/app.js"]), fakePerf([])),
    ).toEqual(["https://shop.example.com"]);
  });

  it("takes the union of both sources", () => {
    expect(
      observedScriptOrigins(
        fakeDoc(["https://a.example.com/x.js"]),
        fakePerf(["https://b.example.com/y.js"]),
      ),
    ).toEqual(["https://a.example.com", "https://b.example.com"]);
  });

  // Phantoms are how a detection control dies: report noise and whoever reads the warnings
  // stops reading them. A junk RELATIVE value resolves to our own origin (expected, so not
  // reported); an unparseable one is dropped entirely.
  it("never invents a third-party origin from junk", () => {
    expect(observedScriptOrigins(fakeDoc(["::::"]), fakePerf([]))).toEqual([
      "https://shop.example.com",
    ]);
    expect(
      observedScriptOrigins(fakeDoc(["https://[", "//"]), fakePerf([])),
    ).toEqual([]);
  });

  // `javascript:` stringifies its origin to the literal "null". Reporting that would be a
  // phantom — and such a script is the NONCE's to refuse, not the inventory's to name.
  it("reports only http(s) origins, never an opaque one", () => {
    expect(
      observedScriptOrigins(
        fakeDoc(["javascript:alert(1)", "data:text/js,1"]),
        fakePerf([]),
      ),
    ).toEqual([]);
  });

  it("survives a browser with no resource timeline", () => {
    const noPerf = {
      getEntriesByType: () => {
        throw new Error("unsupported");
      },
    } as unknown as Performance;
    expect(
      observedScriptOrigins(fakeDoc(["https://a.example.com/x.js"]), noPerf),
    ).toEqual(["https://a.example.com"]);
  });
});


describe("the card fields are checked before they leave the page (2026-09-08)", () => {
  const good = { cardNumber: "4111 1111 1111 1111", month: "09", year: "2030", cardCode: "987" };
  const now = new Date(2026, 8, 8); // September 2026

  it("passes a well-shaped card", () => {
    expect(cardFieldProblem(good, now)).toBeNull();
    expect(cardFieldProblem({ ...good, cardNumber: "4111111111111111" }, now)).toBeNull();
  });

  it("asks for the full shape — two-digit month, four-digit year (John, 2026-09-08)", () => {
    expect(cardFieldProblem({ ...good, year: "30" }, now)).toMatch(/four digits/);
    expect(cardFieldProblem({ ...good, month: "9" }, now)).toMatch(/two digits/);
  });

  it("names the year when it is six digits — the sandbox case", () => {
    expect(cardFieldProblem({ ...good, year: "203011" }, now)).toMatch(/expiry year/);
  });

  it("catches an expired card before a round trip", () => {
    expect(cardFieldProblem({ ...good, month: "08", year: "2026" }, now)).toMatch(/expired/);
    expect(cardFieldProblem({ ...good, month: "09", year: "2026" }, now)).toBeNull();
  });

  it("names the month, the number and the code", () => {
    expect(cardFieldProblem({ ...good, month: "13" }, now)).toMatch(/month/);
    expect(cardFieldProblem({ ...good, cardNumber: "4111" }, now)).toMatch(/card number/);
    expect(cardFieldProblem({ ...good, cardCode: "12" }, now)).toMatch(/security code/);
    // PQ-34: every message a buyer can read is dash-free.
    for (const bad of [
      { ...good, cardNumber: "4111" },
      { ...good, cardNumber: "4111 1111 1111 1112" },
      { ...good, month: "9" },
      { ...good, month: "13" },
      { ...good, year: "28" },
      { ...good, month: "08", year: "2026" },
      { ...good, year: "2099" },
      { ...good, cardCode: "12" },
    ]) {
      const msg = cardFieldProblem(bad, now);
      expect(msg).not.toBeNull();
      expect(msg).not.toMatch(/[\u2013\u2014]/);
    }
  });

  it("catches a mistyped digit with the Luhn check, in our words", () => {
    expect(cardFieldProblem({ ...good, cardNumber: "4111 1111 1111 1112" }, now)).toMatch(
      /One of the digits/,
    );
    expect(luhnValid("4111111111111111")).toBe(true);
    expect(luhnValid("378282246310005")).toBe(true); // a 15-digit Amex test number
    expect(luhnValid("4111111111111112")).toBe(false);
    expect(luhnValid("")).toBe(false);
  });

  it("caps each field where the browser can enforce it", () => {
    expect(CARD_FIELD_MAX_LENGTH).toEqual({ cardNumber: 23, month: 2, year: 4, cardCode: 4 });
  });
});

describe("the card number is drawn in groups of four (John, 2026-09-08)", () => {
  it("groups as the buyer types and strips everything that is not a digit", () => {
    expect(formatCardNumber("4111")).toBe("4111");
    expect(formatCardNumber("41111")).toBe("4111 1");
    expect(formatCardNumber("4111111111111111")).toBe("4111 1111 1111 1111");
    expect(formatCardNumber("4111-1111 1111.1111")).toBe("4111 1111 1111 1111");
    expect(formatCardNumber("378282246310005")).toBe("3782 8224 6310 005");
  });

  it("never grows past 19 digits, whatever is pasted", () => {
    expect(formatCardNumber("1".repeat(40))).toBe("1111 1111 1111 1111 111");
  });

  it("the short boxes take digits only, capped", () => {
    expect(digitsOnly("09", 2)).toBe("09");
    expect(digitsOnly("203011", 4)).toBe("2030");
    expect(digitsOnly("9a8b7", 4)).toBe("987");
  });
});


describe("testModeNotice (the sandbox names its test card; production never does)", () => {
  const sandbox: PaymentConfig = {
    provider: "authnet",
    script_url: "https://jstest.authorize.net/v1/Accept.js",
    values: { apiLoginId: "x", clientKey: "y", environment: "sandbox" },
  };

  it("sandbox: shows Authorize.net's documented test card, with no dash", () => {
    const notice = testModeNotice(sandbox);
    expect(notice).toBe(
      "Test mode: use card 4111 1111 1111 1111, any future expiry, any CVV. No card is charged.",
    );
    expect(notice).not.toMatch(/[\u2013\u2014]/);
  });

  it("production: shows nothing", () => {
    expect(
      testModeNotice({
        ...sandbox,
        script_url: "https://js.authorize.net/v1/Accept.js",
        values: { ...sandbox.values, environment: "production" },
      }),
    ).toBeNull();
  });

  it("no environment reported, or no config: shows nothing (the silent case is the safe one)", () => {
    const { environment: _omit, ...rest } = sandbox.values;
    void _omit;
    expect(testModeNotice({ ...sandbox, values: rest })).toBeNull();
    expect(testModeNotice(null)).toBeNull();
  });

  it("a sandbox processor with no known test card says test mode without a number", () => {
    expect(testModeNotice({ ...sandbox, provider: "stripe" })).toBe("Test mode: no card is charged.");
  });
});
