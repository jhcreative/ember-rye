// Ecom module — the SITE-LEVEL Payments panel on the Commerce tab (ECOM-FRESH-M6b).
//
// WHY THE ECOM MODULE NOW DECLARES A SiteConfig AT ALL. It declared none until this story, and
// the Commerce tab's own header says it exists for "two site-level configurations that are both
// OUTBOUND CONNECTIONS". A compliance evidence report is neither a configuration nor an outbound
// connection, so dropping the report into that column because a slot was free is how a tab stops
// meaning anything — the exact drift the route was created to fix.
//
// What belongs there on the tab's own terms is the PAYMENT SURFACE: which processor is installed,
// whether it is configured, and sandbox versus production. That is a genuine site-level
// configuration and it has had no UI at all — `AUTHNET_*` is env-only. So the panel is honest,
// and the evidence document lives one route deeper where a document belongs.
//
// THIS PANEL IS FOUR LINES, NOT A DASHBOARD. Anything that needs a table has already earned its
// own route (PQ-2); the summary endpoint returns exactly the figures shown here and nothing more.

import { useEffect, useState } from "react";
import { Link } from "react-router";

import { Pointer } from "../../components/primitives/Pointer";
import { Stack } from "../../components/primitives/Stack";

import styles from "./PaymentsSiteConfig.module.scss";

import {
  fetchPaymentSurface,
  fetchSummary,
  type EvidenceSummary,
  type PaymentSurface,
} from "./evidence-api";
import {
  retentionAmount,
  retentionUnit,
  summaryHeadline,
  summaryTone,
} from "./evidence-view";

export function PaymentsSiteConfig() {
  const [surface, setSurface] = useState<PaymentSurface | null>(null);
  const [summary, setSummary] = useState<EvidenceSummary | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    Promise.all([fetchPaymentSurface(), fetchSummary()])
      .then(([s, e]) => {
        if (!live) return;
        setSurface(s);
        setSummary(e);
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, []);

  // A LOAD FAILURE SAYS SO. Rendering the empty shape would show "no observations" for a panel
  // that never managed to ask — the one reading this surface must never mistake "we could not
  // check" for "there is nothing to report" (PQ-5).
  if (failed) {
    return <p className="tlr-admin-error">Couldn’t load the payment surface.</p>;
  }
  if (!surface || !summary) {
    return <p className="tlr-admin-hint">Loading payments…</p>;
  }

  const tone = summaryTone(summary);

  return (
    <Stack gap="narrow">
      <dl className={styles.facts}>
        <dt>Processor</dt>
        <dd>
          {surface.provider ? (
            <>
              {surface.provider}
              {surface.configured ? null : (
                // Installed but not configured is a REAL and quiet failure state: the shop
                // renders a payment step that cannot take money. It is named, not implied.
                <span className={styles.warn}> — not configured</span>
              )}
            </>
          ) : (
            "None installed"
          )}
        </dd>

        {surface.environment ? (
          <>
            <dt>Mode</dt>
            <dd>
              {surface.environment === "production" ? (
                "Production"
              ) : (
                // AC-M6b.03 — a shop that believes it is taking money and is not is the worst
                // version of fake status. Sandbox is stated in the panel, not left to be
                // inferred from an env file nobody opens.
                <span className={styles.warn}>Sandbox — no real payment is taken</span>
              )}
            </dd>
          </>
        ) : null}

        <dt>Authorised scripts</dt>
        <dd>
          <span className={styles.num}>{summary.authorised_origin_count}</span>
        </dd>

        <dt>Script monitoring</dt>
        <dd className={tone === "attention" ? styles.warn : undefined}>
          {summaryHeadline(summary)}
        </dd>

        <dt>Evidence kept</dt>
        {/* The retention figure is split so the NUMBER can take the display face while its unit
            stays in the UI face, and the way to the document rides the end of the same line
            (John, 2026-08-04). The document is one route deeper: an assessor artifact is read a
            few times a year, so a permanent nav item would be ink that does not earn its place
            (PQ-2) — but it must stay reachable, and this is the line someone looks at. */}
        <dd>
          <span className={styles.num}>{retentionAmount(summary.retention_days)}</span>{" "}
          {retentionUnit(summary.retention_days)}
          <Link
            className={styles.inlineMore}
            to="/workbench/commerce/ecom/payment-scripts"
          >
            View
            <Pointer direction="right" />
          </Link>
        </dd>
      </dl>
    </Stack>
  );
}
