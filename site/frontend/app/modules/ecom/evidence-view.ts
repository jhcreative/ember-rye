// Payment-script evidence — the view decisions, as pure functions (ECOM-FRESH-M6b).
//
// WHY THESE ARE NOT IN THE COMPONENTS. `frontend-react` has no component-test tooling: vitest
// runs node-only and collects `.test.ts` alone, with no jsdom and no testing-library. Logic
// left inside a `.tsx` is therefore testable only by building a Docker instance and driving a
// browser at it. Every decision worth getting right — what the empty state says, which
// disposition moves to offer, whether a review date is required — lives here instead, where an
// ordinary unit test can reach it.
//
// AND THE SERVER STILL OWNS ALL OF IT. Nothing below is the enforcement; `evidence.py`
// re-checks every rule, because a rule that lives only in a form is a rule anyone with `curl`
// can ignore (AC-M6b.05). These functions decide what to SHOW.

import type { EvidenceSummary, ScriptException } from "./evidence-api";

/** Human labels for the disposition states. The server's vocabulary, in the operator's words. */
export const STATE_LABELS: Record<string, string> = {
  open: "Open",
  investigating: "Investigating",
  resolved_authorised: "Resolved — authorised",
  resolved_removed: "Resolved — removed",
  accepted_risk: "Accepted risk",
};

export function stateLabel(state: string): string {
  return STATE_LABELS[state] ?? state;
}

/** An exception still needing attention. Matches `evidence.OPEN_STATES` on the server. */
export function isOpen(state: string): boolean {
  return state === "open" || state === "investigating";
}

/**
 * The moves to offer for one exception — the SERVER's list, never a list of our own.
 *
 * The endpoint returns `allowed_transitions` precisely so the rules stay in one place. A UI
 * that hardcoded the state machine would drift from `evidence.TRANSITIONS` the first time it
 * changed, and the drift would show up as a control that submits and is refused.
 */
export function offeredTransitions(exception: ScriptException): string[] {
  return exception.allowed_transitions;
}

/** Only `accepted_risk` carries a review date — there is no permanent acceptance (Orly D2). */
export function needsReviewDate(state: string): boolean {
  return state === "accepted_risk";
}

/**
 * Can this disposition be submitted yet? Mirrors the server's refusals so the operator finds
 * out before the round trip, not instead of it.
 */
export function canSubmitDisposition(input: {
  state: string;
  note: string;
  reviewDate: string;
}): boolean {
  if (!input.state) return false;
  if (!input.note.trim()) return false;
  if (needsReviewDate(input.state) && !input.reviewDate) return false;
  return true;
}

export type SummaryTone = "never-run" | "clear" | "attention";

/**
 * What the panel is actually saying, as one value the component branches on.
 *
 * "NEVER RUN" IS ITS OWN ANSWER (AC-M6a.09/AC-M6b.06), and this is the decision the whole
 * function exists for. A shop with no traffic reaches no payment step, so the check has not
 * run — which is NOT the same as "no unauthorised scripts were found", though an empty table
 * under a tidy heading reads exactly like it. Collapsing the two would be the most expensive
 * kind of fake status (PQ-5): it tells someone a control is working when nothing has been
 * checked at all.
 */
export function summaryTone(summary: EvidenceSummary): SummaryTone {
  if (!summary.has_ever_run) return "never-run";
  if (summary.open_exception_count > 0 || summary.overflow_count > 0) return "attention";
  return "clear";
}

/** The one line the panel leads with. Three or four lines total; anything more earns a route. */
export function summaryHeadline(summary: EvidenceSummary): string {
  switch (summaryTone(summary)) {
    case "never-run":
      // Deliberately not "all clear". Nothing has been observed because nothing has been
      // checked, and the sentence says which.
      return "No observations recorded yet — the check runs when a buyer reaches the payment step.";
    case "attention": {
      const parts: string[] = [];
      if (summary.open_exception_count > 0) {
        parts.push(
          `${summary.open_exception_count} unresolved ` +
            (summary.open_exception_count === 1 ? "exception" : "exceptions"),
        );
      }
      if (summary.overflow_count > 0) {
        // AC-M6a.10 — never silent. If the cap has been hit, the list below is incomplete and
        // saying so is the difference between a report and a report that lies by omission.
        parts.push(`${summary.overflow_count} sightings not recorded in detail`);
      }
      return parts.join(" · ");
    }
    default:
      return "No unauthorised script origins outstanding.";
  }
}

/** Retention, in the operator's units. The window must be readable, not buried (AC-M6a.07). */
export function retentionLabel(days: number): string {
  return `${retentionAmount(days)} ${retentionUnit(days)}`;
}

/**
 * The retention figure and its unit, SEPARATELY (John, 2026-08-04).
 *
 * The Commerce panel sets the number in the heavy display face and its unit in the UI face, and
 * CSS cannot select the digits inside a string — so the split has to happen here. `retentionLabel`
 * is now composed FROM these two rather than duplicating the arithmetic, which is what keeps the
 * one-line form and the split form from ever disagreeing about what 396 days is called.
 */
export function retentionAmount(days: number): number {
  return days % 365 === 0 ? days / 365 : Math.round(days / 30.44);
}

export function retentionUnit(days: number): string {
  const amount = retentionAmount(days);
  if (days % 365 === 0) return amount === 1 ? "year" : "years";
  return amount === 1 ? "month" : "months";
}

/**
 * The filename an export downloads as. Dated, because a merchant will accumulate these and an
 * assessor will ask which period one covers.
 */
export function exportFilename(generatedAt: string): string {
  const day = generatedAt.slice(0, 10) || "export";
  return `payment-script-evidence-${day}.txt`;
}
