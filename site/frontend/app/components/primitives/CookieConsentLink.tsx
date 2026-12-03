// CookieConsentLink — the reopen control CONSENT-01 promised and never wired (CONSENT-01
// AC-04, exposed by GA-02's e2e AC-GA-02.07): one text control, in the footer, that hands the
// click to `reopenConsent()`. The bar is listening for exactly that state change and
// reappears on its own.
//
// STATELESS SINCE ADR-0093 / PERF-04: server-rendered `hidden`, unhidden by
// `lib/consent-enhance.ts` when a consumer has registered a need — and, unlike the bar, kept
// visible AFTER an answer too, because a way back to the decision is the entire reason it
// exists. A brochure install with no consumer never unhides it (PQ-5 — no control for a
// question that was never asked).
export function CookieConsentLink() {
  return (
    <button type="button" className="tlr-footer-consent-link" data-tlr-consent-reopen hidden>
      Cookie preferences
    </button>
  );
}
