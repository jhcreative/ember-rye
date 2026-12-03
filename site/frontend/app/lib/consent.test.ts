import { beforeEach, describe, expect, it } from "vitest";

import {
  CONSENT_KEY,
  CONSENT_PURPOSE_ANALYTICS,
  CONSENT_PURPOSE_ECOM_RECOGNITION,
  type ConsentStorage,
  __resetConsentForTests,
  getConsent,
  hasConsentNeed,
  hasConsentNeedFor,
  mayStoreNonEssential,
  readDecision,
  registerConsentNeed,
  reopenConsent,
  setConsent,
  subscribeConsent,
  writeDecision,
} from "./consent";

// CONSENT-01. `frontend-react` has no jsdom, so the COMPONENT is proven on a real instance
// (PP-14) and the decision logic — which is where the guarantees actually live — is proven
// here, pure and storage-injected.

function memory(
  seed?: string,
): ConsentStorage & { value: string | null; writes: number } {
  return {
    value: seed ?? null,
    writes: 0,
    getItem(key: string) {
      return key === CONSENT_KEY ? this.value : null;
    },
    setItem(key: string, v: string) {
      if (key !== CONSENT_KEY) return;
      this.value = v;
      this.writes += 1;
    },
  };
}

beforeEach(() => {
  __resetConsentForTests();
});

describe("the stored decision", () => {
  it("is unknown until a human answers", () => {
    expect(readDecision(memory())).toBe("unknown");
    expect(readDecision(null)).toBe("unknown");
  });

  it("reads back only the two answers it writes", () => {
    expect(readDecision(memory("granted"))).toBe("granted");
    expect(readDecision(memory("denied"))).toBe("denied");
    // Anything else in that key — tampering, an old format — is not an answer.
    expect(readDecision(memory("yes please"))).toBe("unknown");
  });

  it("never writes 'unknown' — an unanswered question stores nothing", () => {
    const store = memory();
    writeDecision(store, "unknown");
    expect(store.value).toBeNull();
    expect(store.writes).toBe(0);
  });

  it("survives a storage that throws", () => {
    const hostile: ConsentStorage = {
      getItem() {
        throw new Error("blocked");
      },
      setItem() {
        throw new Error("blocked");
      },
    };
    expect(readDecision(hostile)).toBe("unknown");
    expect(() => writeDecision(hostile, "granted")).not.toThrow();
  });
});

describe("nothing non-essential is permitted before an answer", () => {
  it("refuses by default — AC-CONSENT-01.01", () => {
    expect(getConsent()).toBe("unknown");
    expect(mayStoreNonEssential()).toBe(false);
  });

  it("still refuses after a decline", () => {
    setConsent("denied");
    expect(mayStoreNonEssential()).toBe(false);
  });

  it("permits only after an explicit grant", () => {
    setConsent("granted");
    expect(mayStoreNonEssential()).toBe(true);
  });
});

describe("the bar asks only when something is asking — AC-CONSENT-01.09", () => {
  it("has no need registered on a site that stores nothing", () => {
    expect(hasConsentNeed()).toBe(false);
  });

  it("counts a purpose once, however many times it is declared", () => {
    registerConsentNeed("ecom-recognition");
    registerConsentNeed("ecom-recognition");
    expect(hasConsentNeed()).toBe(true);
  });
});

// GA-05 — the banner's copy has to know WHICH purpose(s) are asking, not just "something is".
describe("hasConsentNeedFor — which specific purpose is registered (GA-05)", () => {
  it("is false for every purpose before anything registers", () => {
    expect(hasConsentNeedFor(CONSENT_PURPOSE_ANALYTICS)).toBe(false);
    expect(hasConsentNeedFor(CONSENT_PURPOSE_ECOM_RECOGNITION)).toBe(false);
  });

  it("answers per-purpose once one purpose registers, leaving the other false", () => {
    registerConsentNeed(CONSENT_PURPOSE_ANALYTICS);
    expect(hasConsentNeedFor(CONSENT_PURPOSE_ANALYTICS)).toBe(true);
    expect(hasConsentNeedFor(CONSENT_PURPOSE_ECOM_RECOGNITION)).toBe(false);
    // The generic query still just says "something is asking".
    expect(hasConsentNeed()).toBe(true);
  });

  it("answers true for both once both register", () => {
    registerConsentNeed(CONSENT_PURPOSE_ANALYTICS);
    registerConsentNeed(CONSENT_PURPOSE_ECOM_RECOGNITION);
    expect(hasConsentNeedFor(CONSENT_PURPOSE_ANALYTICS)).toBe(true);
    expect(hasConsentNeedFor(CONSENT_PURPOSE_ECOM_RECOGNITION)).toBe(true);
  });

  it("an unregistered/unknown purpose string is simply false, never a crash", () => {
    registerConsentNeed(CONSENT_PURPOSE_ANALYTICS);
    expect(hasConsentNeedFor("some-future-purpose-nobody-registered")).toBe(false);
  });
});

describe("subscribers", () => {
  it("are notified on an answer and on a new need", () => {
    let calls = 0;
    const off = subscribeConsent(() => {
      calls += 1;
    });
    registerConsentNeed("ecom-recognition");
    setConsent("denied");
    expect(calls).toBe(2);

    off();
    setConsent("granted");
    expect(calls).toBe(2);
  });

  it("does not re-notify for a need already registered", () => {
    let calls = 0;
    subscribeConsent(() => {
      calls += 1;
    });
    registerConsentNeed("same");
    registerConsentNeed("same");
    expect(calls).toBe(1);
  });
});

describe("a decision is reversible without clearing browser data — AC-CONSENT-01.04", () => {
  it("re-opens the question and can be answered differently", () => {
    setConsent("denied");
    expect(mayStoreNonEssential()).toBe(false);

    reopenConsent();
    expect(getConsent()).toBe("unknown");
    expect(mayStoreNonEssential()).toBe(false); // still no, until they say yes

    setConsent("granted");
    expect(mayStoreNonEssential()).toBe(true);
  });
});

// `CookieConsentLink` (the footer reopen control, AC-GA-02.07) has no jsdom to render in —
// same constraint as CookieConsent itself (see the file header) — so its render-only-when-
// needed gate is proven here, pure, against the exact predicate the component calls
// (`hasConsentNeed()`), rather than left to the instance e2e alone. The component adds
// nothing on top of this predicate: no `mounted` state lives in consent.ts, and the
// component's own `!mounted` half of its gate is a hydration guard, not decision logic.
describe("the reopen control's gate — hasConsentNeed(), regardless of the current decision", () => {
  it("has nothing to show on a brochure install that registered no need", () => {
    expect(hasConsentNeed()).toBe(false);
  });

  it("shows once something registers a need, before any decision is made", () => {
    registerConsentNeed(CONSENT_PURPOSE_ANALYTICS);
    expect(getConsent()).toBe("unknown");
    expect(hasConsentNeed()).toBe(true);
  });

  it("keeps showing after a decline — the whole point of a reopen control", () => {
    registerConsentNeed(CONSENT_PURPOSE_ANALYTICS);
    setConsent("denied");
    expect(hasConsentNeed()).toBe(true);
  });

  it("keeps showing after a grant too — reversible in both directions", () => {
    registerConsentNeed(CONSENT_PURPOSE_ANALYTICS);
    setConsent("granted");
    expect(hasConsentNeed()).toBe(true);
  });
});
