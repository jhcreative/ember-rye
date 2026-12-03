import styles from "./CookieConsent.module.scss";

// CookieConsent — the one question a site may have to ask, asked once and answered in one
// click either way (CONSENT-01).
//
// It is CORE, not commerce: the ecom module is its first consumer, but a brochure site that
// adds analytics needs the identical thing, and a consent surface owned by a module would
// be unavailable to the site that installed no modules.
//
// STATELESS SINCE ADR-0093 / PERF-04. This renders the bar's MARKUP, `hidden`, on the server;
// `lib/consent-enhance.ts` — running from the public bootstrap on every public document,
// hydrated or not — decides whether to show it, fills the copy for the purposes actually
// registered, and wires the two answers. The four CONSENT-01 rules are enforced there and
// documented there; what this file guarantees is the SHAPE those rules need:
//
//   1. REFUSING IS EXACTLY AS EASY AS ACCEPTING. Two top-level buttons, same size, same
//      weight. Decline FIRST in source order, so a keyboard reaches it first and it can never
//      be the harder of the two to find.
//   4. IT DOCKS TO THE BOTTOM (the stylesheet). PQ-9 reserves the top for content.
//
// `hidden` on the server means a brochure install with no consumer of non-essential storage
// paints nothing and the a11y tree carries nothing — the same "renders nothing" the React
// version achieved with a mounted-gate, without the hydration pass it needed to get there.
//
// `data-tlr-consent` is a CONTRACT, not decoration: the bar floats above other surfaces
// (the cart drawer sits at z-index 70, this at 80), and anything that closes itself on an
// outside click has to be able to recognise this one. Without the marker, answering the
// consent question dismisses whatever is underneath — which is exactly what it did to a
// half-typed checkout the first time this was tried in a browser.
export function CookieConsent() {
  return (
    <div
      className={styles.bar}
      data-tlr-consent
      role="region"
      aria-label="Cookie choice"
      hidden
    >
      <p className={styles.copy} data-tlr-consent-copy />
      <div className={styles.actions}>
        <button type="button" className={styles.button} data-tlr-consent-answer="denied">
          No thanks
        </button>
        <button type="button" className={styles.button} data-tlr-consent-answer="granted">
          Allow
        </button>
      </div>
    </div>
  );
}
