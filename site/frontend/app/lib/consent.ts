// Cookie consent — the decision, its storage, and who is asking (CONSENT-01).
//
// Core has never had a consent surface, and that was correct until now: the only cookies
// core sets are auth/session, which are STRICTLY NECESSARY and exempt from prior consent
// under GDPR/ePrivacy. What changes with M3b is the recognition token — convenience and
// personalisation, which is precisely the category that requires prior, informed,
// freely-given consent. So this is not adjacent polish; it is what makes that feature lawful.
//
// THE DECISION ITSELF IS STORED, and that is not a contradiction. Recording "this person
// said no" is necessary to honour their answer — the alternative is asking again on every
// page, which is its own dark pattern. It is one key, holding one word, readable by nobody
// but this site, and it is written only once a human has answered.
//
// The state lives here rather than in React because two very different consumers need it:
// the banner (a component) and the ecom module's checkout (imperative DOM inside a
// `pageBody` string). A tiny observable store serves both without either owning the other.

export const CONSENT_KEY = "tlr-consent:v1";

// Well-known purpose keys (GA-05). `registerConsentNeed` accepts any string — a future
// consumer is free to invent its own — but the banner's copy (CookieConsent.tsx) has to name
// what it's asking about, so it recognises these two by name rather than staying fully opaque.
// Exported so the two call sites that register/check them (cart-enhance.ts, CookieConsent.tsx)
// share one literal instead of two copies that can drift (PQ-4).
export const CONSENT_PURPOSE_ANALYTICS = "analytics";
export const CONSENT_PURPOSE_ECOM_RECOGNITION = "ecom-recognition";

/** What a visitor answered. `unknown` means they have not been asked, or have not replied. */
export type ConsentDecision = "granted" | "denied" | "unknown";

/** The storage face this module needs — `window.localStorage` satisfies it; tests inject. */
export interface ConsentStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function storage(): ConsentStorage | null {
  try {
    return window.localStorage;
  } catch {
    // Storage blocked (private mode, hardened settings). We cannot remember an answer, so
    // we behave as though none was given: nothing non-essential is written, and the banner
    // may ask again. Degrading toward NOT storing is the only safe direction here.
    return null;
  }
}

/** Read a decision from an injected store — the pure half, for tests. */
export function readDecision(store: ConsentStorage | null): ConsentDecision {
  if (!store) return "unknown";
  try {
    const raw = store.getItem(CONSENT_KEY);
    return raw === "granted" || raw === "denied" ? raw : "unknown";
  } catch {
    return "unknown";
  }
}

export function writeDecision(
  store: ConsentStorage | null,
  decision: ConsentDecision,
): void {
  if (!store || decision === "unknown") return;
  try {
    store.setItem(CONSENT_KEY, decision);
  } catch {
    // A visitor who cannot store an answer still gets the answer HONOURED for this page —
    // the in-memory state below is what consumers read. They will simply be asked again.
  }
}

// ── The live store ──────────────────────────────────────────────────────────────────────

let decision: ConsentDecision | null = null;
// Purposes that have declared they need non-essential storage. The banner asks ONLY when
// something is actually asking (AC-CONSENT-01.09): a brochure site that stores nothing
// beyond its session cookie must not display a consent bar, because it has no question to
// put to the visitor. Asking anyway would be theatre, and theatre is what makes people
// click "accept" without reading.
const needs = new Set<string>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const fn of listeners) fn();
}

/** Subscribe to consent/need changes. Returns an unsubscribe. */
export function subscribeConsent(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The current decision, read from storage the first time and cached after. */
export function getConsent(): ConsentDecision {
  if (decision === null) decision = readDecision(storage());
  return decision;
}

/** May a caller write non-essential storage right now? The one question consumers ask. */
export function mayStoreNonEssential(): boolean {
  return getConsent() === "granted";
}

/**
 * Declare that something on this site wants non-essential storage.
 *
 * Called by the consumer (the ecom cart/checkout), not by core, so the banner's presence
 * tracks what the site actually DOES rather than what it might do. `purpose` is a short
 * opaque key — it exists so two consumers do not double-count, and so a future preferences
 * screen can list what was asked for.
 */
export function registerConsentNeed(purpose: string): void {
  if (needs.has(purpose)) return;
  needs.add(purpose);
  notify();
}

export function hasConsentNeed(): boolean {
  return needs.size > 0;
}

/**
 * Is a SPECIFIC purpose registered (GA-05)? `hasConsentNeed()` only answers "is anything
 * asking" — the banner's copy has to know WHICH thing is asking so it can describe the right
 * one (or the right two) instead of defaulting to ecom's original, now-sometimes-false,
 * "remember your details" line.
 */
export function hasConsentNeedFor(purpose: string): boolean {
  return needs.has(purpose);
}

/** Record the visitor's answer. The ONLY way `granted` ever becomes true. */
export function setConsent(next: "granted" | "denied"): void {
  decision = next;
  writeDecision(storage(), next);
  notify();
}

/**
 * Re-open the question for someone who already answered (AC-CONSENT-01.04).
 *
 * A decision must be reversible without clearing browser data — a visitor who declined and
 * later wants their address remembered has to be able to say so. This clears only the
 * in-memory answer, so the banner reappears; the stored value is overwritten when they
 * answer again.
 */
export function reopenConsent(): void {
  decision = "unknown";
  notify();
}

/** Test seam: drop all in-memory state so a case starts clean. */
export function __resetConsentForTests(): void {
  decision = null;
  needs.clear();
  listeners.clear();
}
