// BACKLOG-0101 — a client's wordmark case and tracking, on EVERY route the name renders.
//
// The site layer reaches public routes only (ADR-0076, structural), and /login and /workbench
// render the same SiteNameLockup in the header. A client mark styled in a hand-edited app.scss
// (Bloom's "BLOOM") was right on the public pages, wrong on the two admin ones, and lost by every
// rebuild. So the two values are DATA (site_settings, exported) and root.tsx prints this rule in
// its per-request <style>, the one that already carries the brand palette on every route.
//
// EMPTY WHEN UNSET, never a rule with `none`/`normal` in it. A site that never set either value
// must render byte-for-byte what it did before (PP-8), and a declared `letter-spacing: normal`
// would stop a name inheriting tracking a site layer set on an ancestor.
//
// THE NAME, NOT THE SUB-LINE. The lockup's second line has its own case (--tlr-lockup-sub-
// transform) and a MEASURED tracking that fits it to the name's width; restyling it would fight
// the fit. Three hosts print the name: the header's one-line span, the lockup's name line, and
// the hero's one-line name. The Workbench crumb (a route label, not the wordmark) is excluded.
//
// DEFENCE IN DEPTH. The backend accepts only the enum and a bounded number (a 422 otherwise), and
// this module re-checks both before anything reaches the <style>: the string lands in an inline
// stylesheet, so anything outside the two shapes is dropped, not escaped.

export type WordmarkCase = "uppercase" | "lowercase";

const CASES: ReadonlySet<string> = new Set(["uppercase", "lowercase"]);
export const WORDMARK_TRACKING_MIN = -0.05;
export const WORDMARK_TRACKING_MAX = 0.3;

const SELECTORS = [
  ".tlr-site-name-text:not(.tlr-lockup):not(.tlr-site-crumb-title)",
  ".tlr-lockup__name",
  ".tlr-hero__name:not(.tlr-lockup)",
].join(",");

/** The rule for root.tsx's inline <style>, or "" when there is nothing to say. */
export function wordmarkStyle(
  wordmarkCase: string | null | undefined,
  trackingEm: number | null | undefined,
): string {
  const decls: string[] = [];
  if (wordmarkCase && CASES.has(wordmarkCase)) decls.push(`text-transform:${wordmarkCase}`);
  if (
    typeof trackingEm === "number" &&
    Number.isFinite(trackingEm) &&
    trackingEm >= WORDMARK_TRACKING_MIN &&
    trackingEm <= WORDMARK_TRACKING_MAX
  ) {
    decls.push(`letter-spacing:${Number(trackingEm.toFixed(3))}em`);
  }
  return decls.length ? `${SELECTORS}{${decls.join(";")}}` : "";
}
