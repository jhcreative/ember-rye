// Google Analytics (GA4) bootstrap — gtag.js + Consent Mode v2, Basic implementation (GA-02).
//
// BASIC CONSENT MODE (ADR-0086): nothing in this file runs until a visitor has explicitly
// granted consent. There is no "load gtag with everything denied and wait for an update"
// branch — the GoogleAnalytics component (components/GoogleAnalytics.tsx) never calls
// `loadGoogleAnalytics` until `getConsent() === 'granted'`, so the whole default→update→config
// sequence below fires ONCE, right after grant, not on page load for every visitor.
//
// Split into a pure half (this file's exported functions down to `loadGoogleAnalytics`) and an
// impure half (`loadGoogleAnalytics` itself: the DOM/window work — creating the <script>
// element, setting its nonce, calling the real `window.gtag`). `vitest.config.ts` runs
// `environment: "node"` for this template (no jsdom) — component/DOM behavior is proven on a
// real instance (PP-14), the pure decision logic is proven here.

/** The four Consent Mode v2 signals gtag expects, keyed exactly as Google's API names them. */
export type GtagConsentSignals = {
  ad_storage: "granted" | "denied";
  ad_user_data: "granted" | "denied";
  ad_personalization: "granted" | "denied";
  analytics_storage: "granted" | "denied";
};

/** One `gtag(...)` invocation, as the argument tuple `dataLayer.push` receives. */
export type GtagCall = readonly [string, ...unknown[]];

const CONSENT_DEFAULTS: GtagConsentSignals = {
  ad_storage: "denied",
  ad_user_data: "denied",
  ad_personalization: "denied",
  analytics_storage: "denied",
};

/**
 * The exact, ordered `gtag()` call sequence Basic Consent Mode fires once a visitor grants
 * (GA-02, ADR-0086). Google's documented shape sets consent defaults before any config call;
 * because Basic mode withholds the whole bootstrap until consent exists, "default" and
 * "update" collapse into the same moment here instead of default running on page load and
 * update running later when a CMP reports back.
 *
 * Order matters and is asserted by the tests, not just described in prose:
 *   1. consent default — all four signals denied (the recorded starting position, per
 *      Google's docs: defaults must be set before the config call that starts sending hits)
 *   2. consent update — analytics_storage granted (the visitor's actual answer)
 *   3. js — the standard gtag.js initialisation call (a Date, per Google's own snippet)
 *   4. config — starts sending hits under the measurement ID
 */
export function gtagBootstrapSequence(
  measurementId: string,
  now: Date = new Date(),
): GtagCall[] {
  return [
    ["consent", "default", CONSENT_DEFAULTS],
    ["consent", "update", { analytics_storage: "granted" }],
    ["js", now],
    ["config", measurementId],
  ];
}

/**
 * Should the consent→load subscriber act on this notification? Pure — no DOM, no `window`,
 * no `gtag`. This is GA-02's double-fire guard (AC-GA-02.07): once `alreadyLoaded` is true,
 * every later notification is a no-op, which is what makes a decline → reopen → accept path
 * fire `gtag.js` and `config` exactly once instead of twice.
 */
export function shouldBootstrapGtag(
  consent: string,
  alreadyLoaded: boolean,
): boolean {
  return !alreadyLoaded && consent === "granted";
}

/**
 * The impure half: pushes the bootstrap sequence onto `window.dataLayer` via a real `gtag`
 * stub, then injects the gtag.js loader script.
 *
 * NONCE MECHANICS (GA-02 — a documented gotcha, not optional detail): the nonce is set via
 * the element's `.nonce` PROPERTY, never `setAttribute('nonce', ...)`. Browsers deliberately
 * blank the `nonce` CONTENT ATTRIBUTE once an element is parsed (so a same-origin script can't
 * read another tag's nonce back out via a selector like `script[nonce^="a"]`) — but a script
 * element created and inserted at RUNTIME, as this one is, was never parsed by the HTML
 * parser, so `setAttribute` would leave the nonce sitting in the one place some engines only
 * honor it for markup-parsed nodes. The failure is silent: CSP blocks the script, nothing
 * throws, and it is visible only in the network tab — exactly the class of bug PP-14's instance
 * e2e exists to catch (AC-GA-02.06), not something this pure module can prove on its own.
 */
export function loadGoogleAnalytics(
  measurementId: string,
  nonce: string | undefined,
): void {
  const w = window as typeof window & {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  };
  w.dataLayer = w.dataLayer ?? [];
  // gtag.js reads only Arguments objects off dataLayer; an array is silently skipped, so the tag
  // loads and GA reports it connected while consent, js and config never run (BACKLOG-0442).
  // Google's own snippet is `function gtag(){dataLayer.push(arguments);}`, and this is that.
  w.gtag = function gtag() {
    w.dataLayer!.push(arguments);
  };

  for (const call of gtagBootstrapSequence(measurementId)) {
    w.gtag(...call);
  }

  const script = document.createElement("script");
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(measurementId)}`;
  // `.nonce` PROPERTY — see the doc comment above. NOT `setAttribute`.
  if (nonce) script.nonce = nonce;
  document.head.appendChild(script);
}
