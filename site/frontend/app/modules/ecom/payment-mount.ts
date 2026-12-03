// The provider-agnostic payment mount's DECISIONS (ECOM-FRESH-M5), extracted from its DOM.
//
// `frontend-react` has no jsdom and no component-test tooling, so logic left inside the
// enhancer is testable ONLY through Docker. Everything here is pure: which provider is
// installed, whether its script is already on the page, and how each processor's token
// shape collapses into the one the protocol takes.
//
// THE POINT OF THIS FILE. AC-M5.09 says the buyer sees one form whichever processor a shop
// installed — same drawer, same width, same copy, same error and success wording. That only
// stays true if the differences between processors live in exactly one place and are
// enumerable. This is that place. A fourth processor adds a case here and nothing else; if
// a change to a processor's handling needs an edit in `cart-enhance.ts`, the seam has been
// breached and the three checkouts have started to diverge.

/** What `GET /api/modules/ecom/payments/config` returns (200). */
export interface PaymentConfig {
  provider: string;
  script_url: string;
  values: Record<string, string>;
}

/** Every processor this module can mount. Mirrors `payments.all_provider_names()`. */
export const KNOWN_PROVIDERS = ["authnet", "square", "stripe"] as const;
export type ProviderName = (typeof KNOWN_PROVIDERS)[number];

export function isKnownProvider(name: string): name is ProviderName {
  return (KNOWN_PROVIDERS as readonly string[]).includes(name);
}

/**
 * Is this config mountable?
 *
 * A shop can be configured enough to answer the config route and still not be mountable —
 * an unbuilt adapter, an empty script URL. Refusing HERE, before anything is rendered, is
 * what keeps AC-M5.08 true: the buyer gets the honest "this shop cannot take cards yet"
 * sentence rather than a payment step that renders and then fails silently.
 */
export function canMount(
  config: PaymentConfig | null,
): config is PaymentConfig {
  return (
    !!config &&
    typeof config.script_url === "string" &&
    config.script_url.startsWith("https://") &&
    isKnownProvider(config.provider)
  );
}

/**
 * The DOM id the provider's script tag carries.
 *
 * Deterministic and per-provider, because the mount runs again on every `renderDrawer()`
 * (the M1b enhancer defect class — anything inside the `dangerouslySetInnerHTML` container
 * is one React re-sync from being replaced). A script appended twice would run the SDK
 * twice and, for at least one processor, register two sets of handlers on the same fields.
 * So the loader looks for this id first and appends only when it is absent.
 */
export function scriptElementId(provider: string): string {
  return `tlr-pay-sdk-${provider}`;
}

/**
 * Collapse a processor's token shape into the single opaque string the protocol takes.
 *
 * `POST /transactions/{id}/pay` accepts ONE field, `token`. Accept UI does not produce one:
 * it produces `dataDescriptor` + `dataValue`, and the Python adapter splits them back apart
 * on `|` (`AuthnetProvider.charge`). That pipe is a genuine Authorize.net quirk, and this
 * function is the only place in the frontend that knows it exists — which is the whole
 * reason the seam is here rather than in the enhancer.
 *
 * Returns null when the fields are not present or not strings, so a malformed SDK response
 * becomes an honest failure rather than the literal string "undefined|undefined" reaching
 * the charge route.
 */
export function tokenFromProviderResponse(
  provider: string,
  response: unknown,
): string | null {
  if (typeof response !== "object" || response === null) return null;
  const r = response as Record<string, unknown>;

  switch (provider) {
    case "authnet": {
      // Accept UI nests the pair under `opaqueData`.
      const opaque =
        typeof r.opaqueData === "object" && r.opaqueData !== null
          ? (r.opaqueData as Record<string, unknown>)
          : r;
      const descriptor = opaque.dataDescriptor;
      const value = opaque.dataValue;
      if (typeof descriptor !== "string" || typeof value !== "string")
        return null;
      if (descriptor.length === 0 || value.length === 0) return null;
      // The pipe is the adapter's agreed separator. A descriptor containing one would make
      // the split ambiguous — Authorize.net's descriptors are fixed identifiers that never
      // do, but asserting it costs nothing and a silent mis-split would charge nothing and
      // say nothing.
      if (descriptor.includes("|")) return null;
      return `${descriptor}|${value}`;
    }
    case "square": {
      // Web Payments SDK: `tokenize()` resolves with `{ status, token }`.
      const token = r.token;
      if (r.status !== undefined && r.status !== "OK") return null;
      return typeof token === "string" && token.length > 0 ? token : null;
    }
    case "stripe": {
      // Payment Elements: `createPaymentMethod()` resolves with `{ paymentMethod: { id } }`.
      const pm =
        typeof r.paymentMethod === "object" && r.paymentMethod !== null
          ? (r.paymentMethod as Record<string, unknown>)
          : null;
      const id = pm?.id ?? r.id;
      return typeof id === "string" && id.length > 0 ? id : null;
    }
    default:
      return null;
  }
}

/**
 * Did tokenisation fail because the SHOP is misconfigured, rather than the card?
 *
 * The distinction is the difference between an honest message and an insulting one. A buyer
 * whose card is fine, typing into a shop whose keys are wrong, must not be told to check
 * their card — they will check it, retype it, and try a second card, and none of it can
 * work. Nothing they own is broken.
 *
 * MEASURED: `E_WC_21` — "User authentication failed due to invalid authentication values" —
 * observed 2026-08-02 against the live sandbox when the public client key did not belong to
 * the account whose API login id was configured.
 *
 * MEASURED: `E_WC_02` — "A HTTPS connection is required." — observed 2026-10-02 on rsb-demo
 * served over plain http (`:8696`), while the same keys over https (`:8697`) answered
 * `I_WC_01`. The shop's transport is wrong, not the card.
 *
 * Those two are the codes this recognises.
 *
 * Deliberately NOT a table of every `E_WC_*` code: some of them ARE card-field validation,
 * and guessing which is which would trade one wrong message for another. Anything
 * unrecognised keeps the retryable wording, which is the safe default — it invites a retry
 * that might work, rather than telling a buyer to give up on a shop that is actually fine.
 */
export function isProviderConfigFailure(response: unknown): boolean {
  if (typeof response !== "object" || response === null) return false;
  const messages = (response as { messages?: { message?: unknown } }).messages;
  const list = messages?.message;
  if (!Array.isArray(list)) return false;
  return list.some(
    (m) =>
      typeof m === "object" &&
      m !== null &&
      ((m as { code?: unknown }).code === "E_WC_21" ||
        (m as { code?: unknown }).code === "E_WC_02"),
  );
}

/**
 * The sentence shown while the fields are being brought up, and the one shown beside them.
 *
 * ONE string for every processor (AC-M5.09) — naming the provider here would make the
 * buyer's experience differ by shop, which is the thing this story exists to prevent.
 *
 * THE WORDING CHANGED WITH THE ARCHITECTURE (ADR-0060 revised 2026-08-02) and it had to.
 * It used to read "entered directly with our payment provider — this shop never sees them",
 * which was true of a hosted iframe and is NOT true now: under Accept.js the input elements
 * are ours, on a page we serve. What remains true — and is the part a buyer actually cares
 * about — is that the number is sent straight to the processor and never reaches this shop's
 * servers. Saying the older, warmer thing would be exactly the kind of reassuring falsehood
 * PQ-5 exists to forbid, and on the one screen where trust is the product.
 */
export const MOUNTING_NOTE = "Opening the secure payment form…";
export const MOUNTED_NOTE =
  // "stored\u00a0here." is tied (PQ-5e): at 390px "here." sat alone on the last line.
  "Your card details go straight to our payment provider. They are never sent to this shop's servers, and never stored\u00a0here.";

// ── Test mode says so, beside the card fields (Round 1 Q2, Orly's deploy gate, 2026-12-01) ──
//
// A sandbox shop takes no money, and a buyer who does not know that either types a real card
// into it or gives up. So in test mode the form names the test card. The PROCESSOR decides
// what test mode is: the adapter reports it in its public config (`values.environment`,
// "sandbox" or "production"; Authorize.net's `client_config`), and nothing else is read. No
// environment, or anything but "sandbox", shows nothing: production must never show a test
// card, so the absent case is the silent one.

/** The documented sandbox card per processor, grouped as the card box shows it. Authorize.net's
 *  sandbox Visa (tools/authnet/make_test_transaction.py, TEST_CARD). A processor with no entry
 *  gets the notice without a number rather than a number that would be declined. */
export const SANDBOX_TEST_CARDS: Partial<Record<ProviderName, string>> = {
  authnet: "4111 1111 1111 1111",
};

/** The sentence a sandbox checkout shows beside the card fields, or null outside test mode. */
export function testModeNotice(config: PaymentConfig | null): string | null {
  if (!config || config.values?.environment !== "sandbox") return null;
  const card = isKnownProvider(config.provider) ? SANDBOX_TEST_CARDS[config.provider] : undefined;
  return card
    ? `Test mode: use card ${card}, any future expiry, any CVV. No card is charged.`
    : "Test mode: no card is charged.";
}

/**
 * Every script origin that has actually executed on this page.
 *
 * Two sources, because neither alone is complete: `performance` knows about resources the
 * browser fetched (including ones a script injected after load, which is the interesting
 * case), and `document.scripts` knows about tags present now (including ones added before
 * the performance buffer was read, or after it filled). Their union is what ran.
 *
 * Inline scripts contribute no origin and are deliberately not reported here — they are
 * governed by the nonce, which is a stronger control than an inventory: an injected inline
 * script without the per-response nonce never executes at all.
 */
export function observedScriptOrigins(
  doc: Document,
  perf: Performance,
): string[] {
  const origins = new Set<string>();
  const add = (url: string) => {
    try {
      // Relative and same-origin urls resolve to our own origin, which the server treats as
      // expected. A malformed url is not a finding, it is noise.
      const parsed = new URL(url, doc.baseURI);
      // http(s) ONLY. A `javascript:` or `data:` url has an opaque origin that stringifies
      // to "null", and reporting that as an unauthorised origin would be a phantom — the
      // fastest way to train whoever reads these warnings to stop reading them. Such a
      // script is a real concern, but it is the NONCE's to refuse, not the inventory's to
      // name: without the per-response nonce it never executes at all.
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return;
      origins.add(parsed.origin);
    } catch {
      /* not a url we can attribute — ignore rather than report a phantom */
    }
  };

  for (const el of doc.querySelectorAll("script[src]")) {
    const src = el.getAttribute("src");
    if (src) add(src);
  }
  try {
    for (const entry of perf.getEntriesByType("resource")) {
      const e = entry as PerformanceResourceTiming;
      if (e.initiatorType === "script") add(e.name);
    }
  } catch {
    /* PerformanceObserver unavailable — the document scan still stands */
  }
  return [...origins].sort();
}

// ── The four card fields, checked BEFORE they leave the page (2026-09-08) ────────────────
//
// Found on the sandbox: the expiry-year box accepted "203011". Accept.js then refused the
// dispatch, and the buyer read a sentence about the shop being misconfigured. Two fixes, both
// here so they are unit-testable without a browser: a hard length per field (`maxlength`),
// and a plain-language check that runs before `dispatchData` and names the field that is
// wrong. Accept.js's own E_WC_05–08 stay as the backstop; a buyer should never need them.

/** `maxlength` per field. The card number allows its group spaces (23 = 19 digits + 4). */
export const CARD_FIELD_MAX_LENGTH: Record<"cardNumber" | "month" | "year" | "cardCode", number> = {
  cardNumber: 23,
  month: 2,
  year: 4,
  cardCode: 4,
};

/** How many characters each field is drawn for — its width is "just big enough + padding
 *  for the expected data" (John, 2026-09-08): a grouped 19-digit number, MM, YYYY, 3–4. */
export const CARD_FIELD_CHARS: Record<"cardNumber" | "month" | "year" | "cardCode", number> = {
  cardNumber: 23,
  month: 3, // two digits, drawn for three: "MM" is wider than "09" and was clipped at 2 (John, 2026-09-08)
  year: 4,
  cardCode: 4,
};

/**
 * The card number as the buyer should see it: digits only, in groups of four, at most 19
 * digits (John, 2026-09-08 — "4111 1111 1111 1111", never "4111111111111111"). Applied on
 * every input event; the digits are what leave the page.
 */
export function formatCardNumber(raw: string): string {
  const digits = raw.replace(/\D+/g, "").slice(0, 19);
  return digits.replace(/(\d{4})(?=\d)/g, "$1 ");
}

/** Digits only, capped — the expiry and security-code boxes take nothing else. */
export function digitsOnly(raw: string, max: number): string {
  return raw.replace(/\D+/g, "").slice(0, max);
}

/** The Luhn check every card number satisfies — a typo is caught here, not by the processor. */
export function luhnValid(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = Number(digits[i]);
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return digits.length > 0 && sum % 10 === 0;
}

export interface CardFieldValues {
  cardNumber: string;
  month: string;
  year: string;
  cardCode: string;
}

/**
 * The first thing wrong with the card fields, as a sentence for the buyer — or null when the
 * values are shaped well enough to hand to the processor. Shape only: this does not (and must
 * not) validate the card itself; the processor does that, and a wrong answer here would stop
 * a valid card. Expiry is checked against the current month so "already expired" is caught
 * before a round trip too.
 */
export function cardFieldProblem(
  values: CardFieldValues,
  now: Date = new Date(),
): string | null {
  const digits = values.cardNumber.replace(/\s+/g, "");
  if (!/^\d{13,19}$/.test(digits)) return "Check the card number. It should be 13 to 19 digits.";
  if (!luhnValid(digits)) return "Check the card number. One of the digits looks wrong.";
  // Exactly the shape the box is drawn for (John, 2026-09-08): two digits, four digits,
  // three or four digits. A one-digit month or a two-digit year is not a shape the
  // processor is handed — the buyer is asked for the full value instead.
  if (!/^\d{2}$/.test(values.month.trim())) return "Enter the expiry month as two digits, like 09.";
  const month = Number(values.month.trim());
  if (month < 1 || month > 12) return "The expiry month must be between 01 and 12.";
  const year = values.year.trim();
  if (!/^\d{4}$/.test(year)) return "Enter the expiry year as four digits, like 2028.";
  const fullYear = Number(year);
  const thisYear = now.getFullYear();
  const thisMonth = now.getMonth() + 1;
  if (fullYear < thisYear || (fullYear === thisYear && month < thisMonth))
    return "That card has expired. Check the expiry date.";
  if (fullYear > thisYear + 30) return "Check the expiry year. It looks too far ahead.";
  if (!/^\d{3,4}$/.test(values.cardCode.trim())) return "Enter the 3 or 4 digit security code.";
  return null;
}
