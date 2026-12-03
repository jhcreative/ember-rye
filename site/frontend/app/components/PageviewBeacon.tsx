import { useEffect } from "react";
import { useLocation } from "react-router";

import { isGatedPath } from "../lib/auth";
import { endPage, sendPageview, startPage } from "../lib/pageview-beacon";

// PageviewBeacon — GA-06's cookieless, consent-free visitor counter. Mounted UNCONDITIONALLY
// in root.tsx (never gated on `ga_measurement_id`, unlike GoogleAnalytics — this is the whole
// point: an honest visitor count that exists whether or not GA is configured at all).
//
// STRUCTURALLY INDEPENDENT OF GA AND OF CONSENT — this file imports neither `lib/consent` nor
// anything GA-related, and never calls `getConsent()`. It fires whether or not the
// CookieConsent banner has ever rendered and whether or not a visitor has granted, denied, or
// ignored it (AC-GA-06.01, AC-GA-06.02). There is nothing about consent state to check here.
//
// FIRES ON MOUNT AND ON EVERY ROUTE CHANGE: `useLocation().pathname` is the effect's only
// dependency, so it re-fires exactly once per client-side navigation (React Router keeps this
// component mounted across route changes — it lives in the root layout, not inside `<Outlet/>`
// — so this is a real route-change re-fire, not a fresh mount each time).
//
// PUBLIC ROUTES ONLY — a judgment call, not an explicit AC: gated on `!isGatedPath`, the same
// predicate root.tsx already uses to keep the ALT-02 site layer and page-transition animation
// off `/workbench` and `/ops`. A "visitor count" answers "how many people visited the site";
// an editor clicking through their own admin panel is not a visitor, and counting it would be
// exactly the kind of metric-measures-the-wrong-thing PQ-5 rules out. If John wants admin
// traffic counted too, this is a one-line change (drop the `isGatedPath` guard below).
export function PageviewBeacon() {
  const { pathname } = useLocation();

  useEffect(() => {
    // Leaving the public site for /workbench or /login ends the page too (BACKLOG-0283b).
    if (isGatedPath(pathname)) {
      endPage();
      return;
    }
    void sendPageview(pathname);
    startPage(pathname);
  }, [pathname]);

  return null;
}
