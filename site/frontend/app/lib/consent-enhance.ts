// Cookie consent — the plain-DOM half of CONSENT-01 (ADR-0093 / PERF-04 step 2).
//
// The bar and the footer reopen control are SERVER-RENDERED, `hidden`, by the stateless
// `CookieConsent` / `CookieConsentLink` components; this file is what shows, fills and wires
// them. It runs from `enhanceChrome` on every public document, hydrated or not, so there is
// exactly one implementation of the four CONSENT-01 rules on the client:
//
//   1. Refusing is exactly as easy as accepting — both buttons are in the markup, same size.
//   2. Nothing non-essential is written before an answer — this file writes only on a click.
//   3. It appears only when something is actually asking (`hasConsentNeed()`), and only while
//      the question is unanswered. A brochure install with no consumer never unhides it.
//   4. It docks to the bottom — the stylesheet's, not ours.
//
// GA-02 lives here too: on a site whose `<body data-tlr-ga>` carries a measurement id, the
// analytics need is registered and gtag loads on grant — once, through the same
// `shouldBootstrapGtag` gate the React component used. A site with no id never registers the
// need (AC-GA-02.04), structurally, because the attribute is absent.

import {
  CONSENT_PURPOSE_ANALYTICS,
  CONSENT_PURPOSE_ECOM_RECOGNITION,
  getConsent,
  hasConsentNeed,
  hasConsentNeedFor,
  registerConsentNeed,
  reopenConsent,
  setConsent,
  subscribeConsent,
} from "./consent";
import { loadGoogleAnalytics, shouldBootstrapGtag } from "./google-analytics";

/**
 * The bar's copy for the purposes actually registered (GA-05). PURE and exported for the
 * test: the copy must never claim a purpose that is not asking — "remember your details" on
 * a GA-only site is a false statement, not a rounding error (BP-4 is compelling AND true).
 */
export function consentCopy(wantsRecognition: boolean, wantsAnalytics: boolean): {
  copy: string;
  acceptLabel: string;
} {
  const copy =
    wantsRecognition && wantsAnalytics
      ? "This site can remember your details on this device, and uses Google Analytics " +
        "to understand its traffic. Only for that. Nothing is sold or shared."
      : wantsAnalytics
        ? "This site uses Google Analytics to understand its traffic. No data is shared " +
          "beyond that."
        : "This site can remember your details on this device, so you do not have to " +
          "type them again next time. Only for that. Nothing is sold or shared.";
  // "Remember me" on a GA-only site would repeat the false claim in two words (AC-GA-05.01).
  return { copy, acceptLabel: wantsRecognition ? "Remember me" : "Allow" };
}

export function enhanceConsent(root: Document, opts: { nonce: string | undefined }): () => void {
  const bar = root.querySelector<HTMLElement>("[data-tlr-consent]");
  const link = root.querySelector<HTMLElement>("[data-tlr-consent-reopen]");
  const gaId = root.body?.dataset.tlrGa;

  // GA-02 — declare the need the moment a GA-configured document's chrome is enhanced; load
  // gtag on grant, exactly once per document (decline → reopen → accept still loads once).
  let gtagLoaded = false;
  const maybeLoadGtag = () => {
    if (!gaId) return;
    if (!shouldBootstrapGtag(getConsent(), gtagLoaded)) return;
    gtagLoaded = true;
    loadGoogleAnalytics(gaId, opts.nonce);
  };
  if (gaId) registerConsentNeed(CONSENT_PURPOSE_ANALYTICS);

  const render = () => {
    const asking = hasConsentNeed();
    if (link) link.hidden = !asking;
    if (!bar) return;
    const show = asking && getConsent() === "unknown";
    if (show) {
      const { copy, acceptLabel } = consentCopy(
        hasConsentNeedFor(CONSENT_PURPOSE_ECOM_RECOGNITION),
        hasConsentNeedFor(CONSENT_PURPOSE_ANALYTICS),
      );
      const copyEl = bar.querySelector<HTMLElement>("[data-tlr-consent-copy]");
      const accept = bar.querySelector<HTMLElement>('[data-tlr-consent-answer="granted"]');
      if (copyEl) copyEl.textContent = copy;
      if (accept) accept.textContent = acceptLabel;
    }
    bar.hidden = !show;
  };

  const onBarClick = (e: Event) => {
    const btn = (e.target as Element | null)?.closest?.("[data-tlr-consent-answer]");
    if (!(btn instanceof HTMLElement)) return;
    const answer = btn.dataset.tlrConsentAnswer;
    if (answer === "granted" || answer === "denied") setConsent(answer);
  };
  const onReopen = () => reopenConsent();

  bar?.addEventListener("click", onBarClick);
  link?.addEventListener("click", onReopen);
  const unsubscribe = subscribeConsent(() => {
    render();
    maybeLoadGtag();
  });
  render();
  maybeLoadGtag();

  return () => {
    unsubscribe();
    bar?.removeEventListener("click", onBarClick);
    link?.removeEventListener("click", onReopen);
  };
}
