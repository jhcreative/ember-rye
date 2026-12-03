// The Ecom module's PAYMENT calls (ECOM-FRESH-M4/M5) and the hold's release (BACKLOG-0369).
//
// Split out of `ecom-api.ts`, which sits at its BACKLOG-0233 ceiling; `ecom-api.ts` re-exports
// everything here, so every import path is unchanged. Same posture as the rest of that file: the
// module's own types and fetch helpers, never in the core OpenAPI, and every call returns a value
// rather than throwing.

// Restated, not imported: `ecom-api.ts` re-exports this file, so importing from it would be a cycle.
const BASE = "/api/modules/ecom";

export interface PaymentTokenResult {
  /** The opaque Accept Hosted form token. It is POSTed to `form_url` and nothing else. */
  token: string;
  form_url: string;
}

export type PaymentTokenOutcome =
  | ({ ok: true } & PaymentTokenResult)
  | { ok: false; code: string | null; status: number };

/** Ask the server for a hosted-payment token. Never throws — every outcome is a value. */
export async function postPaymentToken(
  transactionId: string,
): Promise<PaymentTokenOutcome> {
  try {
    const res = await fetch(
      `${BASE}/transactions/${transactionId}/payment-token`,
      {
        method: "POST",
        headers: { accept: "application/json" },
      },
    );
    if (res.ok)
      return { ok: true, ...((await res.json()) as PaymentTokenResult) };
    const payload = (await res.json().catch(() => ({}))) as {
      error?: { code?: string };
    };
    return { ok: false, code: payload.error?.code ?? null, status: res.status };
  } catch {
    return { ok: false, code: null, status: 0 };
  }
}

/** What `GET /payments/config` answers with (200), or the honest refusal (503). */
export interface PaymentConfigOutcome {
  ok: boolean;
  provider?: string;
  script_url?: string;
  values?: Record<string, string>;
  code?: string | null;
  status?: number;
}

/**
 * What the browser needs to mount the installed processor's fields (ECOM-FRESH-M5).
 *
 * PUBLIC VALUES ONLY — the server decides what is publishable, and its own test forbids a
 * secret appearing here (AC-M5.05). This client never inspects `values`; it hands them to
 * the mount, which hands them to the provider.
 */
export async function fetchPaymentConfig(): Promise<PaymentConfigOutcome> {
  try {
    const res = await fetch(`${BASE}/payments/config`, {
      headers: { accept: "application/json" },
    });
    if (res.ok) {
      const body = (await res.json()) as {
        provider: string;
        script_url: string;
        values: Record<string, string>;
      };
      return { ok: true, ...body };
    }
    const payload = (await res.json().catch(() => ({}))) as {
      error?: { code?: string };
    };
    return { ok: false, code: payload.error?.code ?? null, status: res.status };
  } catch {
    return { ok: false, code: null, status: 0 };
  }
}

/** The outcome of charging a token. `state` is the SERVER's, never the SDK's. */
export interface PayOutcome {
  ok: boolean;
  state?: string;
  reference?: string;
  code?: string | null;
  status?: number;
}

/**
 * Charge the single-use token the provider's fields produced (ECOM-FRESH-M5).
 *
 * ONE FIELD GOES UP: `token`. There is deliberately no amount here — the server reads it
 * off the transaction row, which is what makes a tampered client unable to change what is
 * charged (AC-M5.02). Sending one is a 422, and that refusal is part of the contract
 * rather than a validation accident.
 *
 * Every failure is returned rather than thrown, and mapped to a sentence by
 * `messageForPaymentError`: 402 declined, 409 not-payable/expired/mismatch, 503
 * unconfigured. The processor's own decline text never reaches this function.
 */
export async function postPay(
  transactionId: string,
  token: string,
): Promise<PayOutcome> {
  try {
    const res = await fetch(`${BASE}/transactions/${transactionId}/pay`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({ token }),
    });
    if (res.ok) {
      const body = (await res.json()) as { state: string; reference?: string };
      return { ok: true, ...body };
    }
    const payload = (await res.json().catch(() => ({}))) as {
      error?: { code?: string };
    };
    return { ok: false, code: payload.error?.code ?? null, status: res.status };
  } catch {
    return { ok: false, code: null, status: 0 };
  }
}

/**
 * Report what executed on the payment surface (AC-M5.07).
 *
 * Fire-and-forget: this is a detection control, and a buyer's checkout must never fail, slow
 * down, or show an error because a monitoring call did. Failures are swallowed on purpose —
 * the alternative is a page that breaks when the reporting endpoint has a bad day.
 */
export async function reportPaymentScripts(origins: string[]): Promise<void> {
  try {
    await fetch(`${BASE}/payments/script-report`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ origins: origins.slice(0, 64) }),
      keepalive: true,
    });
  } catch {
    /* detection must never be able to break the buy path */
  }
}

/**
 * Ask the server to confirm a payment it can verify itself.
 *
 * The id comes from the browser, and it is ONLY a lookup key: the server reads the status
 * and the amount from Authorize.net before it moves anything. A client that lies here gets
 * a state it did not want.
 */
export async function confirmPayment(
  transactionId: string,
  providerTransactionId: string,
): Promise<string | null> {
  try {
    const res = await fetch(
      `${BASE}/transactions/${transactionId}/confirm?provider_transaction_id=${encodeURIComponent(providerTransactionId)}`,
      { method: "POST", headers: { accept: "application/json" } },
    );
    if (!res.ok) return null;
    return ((await res.json()) as { state: string }).state;
  } catch {
    return null;
  }
}

/** BACKLOG-0369 — let go of the hold when the buyer steps back from the card form. Never throws:
 *  a release that never arrived is `{ ok: false, code: null }`, and the hold lapses on its own. */
export async function postRelease(
  transactionId: string,
): Promise<{ ok: true } | { ok: false; code: string | null; status: number }> {
  try {
    const res = await fetch(
      `${BASE}/transactions/${encodeURIComponent(transactionId)}/release`,
      { method: "POST", headers: { accept: "application/json" } },
    );
    if (res.ok) return { ok: true };
    let code: string | null = null;
    try {
      code = ((await res.json()) as { error?: { code?: string } }).error?.code ?? null;
    } catch {
      code = null;
    }
    return { ok: false, code, status: res.status };
  } catch {
    return { ok: false, code: null, status: 0 };
  }
}
