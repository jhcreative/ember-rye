// The view decisions for the payment-script evidence surface (ECOM-FRESH-M6b).
//
// The test that matters most here is the empty-state one. Everything else is labelling; that
// one is the difference between telling a merchant a control is working and telling them
// nothing has been checked.

import { describe, expect, it } from "vitest";

import type { EvidenceSummary, ScriptException } from "./evidence-api";
import {
  canSubmitDisposition,
  exportFilename,
  isOpen,
  needsReviewDate,
  offeredTransitions,
  retentionAmount,
  retentionLabel,
  retentionUnit,
  stateLabel,
  summaryHeadline,
  summaryTone,
} from "./evidence-view";

function summary(over: Partial<EvidenceSummary> = {}): EvidenceSummary {
  return {
    authorised_origin_count: 3,
    last_observation_on: "2026-08-03",
    open_exception_count: 0,
    retention_days: 396,
    overflow_count: 0,
    has_ever_run: true,
    ...over,
  };
}

describe("the empty state", () => {
  it("never renders 'not run yet' as 'all clear'", () => {
    // A shop with no traffic reaches no payment step. An empty table under a tidy heading reads
    // as a clean bill of health, and that is a statement nobody has earned the right to make.
    const fresh = summary({ has_ever_run: false, last_observation_on: null });

    expect(summaryTone(fresh)).toBe("never-run");
    expect(summaryHeadline(fresh)).toContain("No observations recorded yet");
    expect(summaryHeadline(fresh)).not.toContain("clear");
  });

  it("distinguishes a genuinely clear shop from one that has never run", () => {
    expect(summaryTone(summary())).toBe("clear");
    expect(summaryTone(summary({ has_ever_run: false }))).toBe("never-run");
    expect(summaryHeadline(summary())).toContain("No unauthorised script origins");
  });
});

describe("what needs attention", () => {
  it("counts unresolved exceptions", () => {
    const s = summary({ open_exception_count: 2 });
    expect(summaryTone(s)).toBe("attention");
    expect(summaryHeadline(s)).toBe("2 unresolved exceptions");
  });

  it("says one exception in the singular", () => {
    expect(summaryHeadline(summary({ open_exception_count: 1 }))).toBe("1 unresolved exception");
  });

  it("surfaces the recording cap even when nothing is unresolved", () => {
    // Orly's D5 — a cap that quietly drops detail turns the list below into a lie by omission.
    // Reaching it means the shop is under attack or badly misconfigured; neither is quiet.
    const s = summary({ open_exception_count: 0, overflow_count: 12 });
    expect(summaryTone(s)).toBe("attention");
    expect(summaryHeadline(s)).toContain("12 sightings not recorded in detail");
  });

  it("reports both together", () => {
    const s = summary({ open_exception_count: 1, overflow_count: 4 });
    expect(summaryHeadline(s)).toBe(
      "1 unresolved exception · 4 sightings not recorded in detail",
    );
  });
});

describe("disposition rules, mirrored for the operator's benefit", () => {
  const exception: ScriptException = {
    id: "x",
    origin: "https://evil.example.com",
    state: "open",
    review_date: null,
    first_seen_at: "2026-08-03T00:00:00Z",
    last_seen_at: "2026-08-03T00:00:00Z",
    reopened_count: 0,
    notes: [],
    allowed_transitions: ["investigating", "resolved_removed", "accepted_risk"],
  };

  it("offers the SERVER's transitions and invents none", () => {
    // The endpoint returns these precisely so the state machine lives in one place. A hardcoded
    // list would drift from `evidence.TRANSITIONS` and show controls that submit and are refused.
    expect(offeredTransitions(exception)).toEqual(exception.allowed_transitions);
    expect(offeredTransitions({ ...exception, allowed_transitions: [] })).toEqual([]);
  });

  it("requires a review date for accepted_risk and for nothing else", () => {
    expect(needsReviewDate("accepted_risk")).toBe(true);
    expect(needsReviewDate("resolved_removed")).toBe(false);
    expect(needsReviewDate("open")).toBe(false);
  });

  it("will not submit without a note", () => {
    // "What did you do about this one?" is the question. A bare state change is not an answer.
    expect(canSubmitDisposition({ state: "investigating", note: "", reviewDate: "" })).toBe(false);
    expect(canSubmitDisposition({ state: "investigating", note: "   ", reviewDate: "" })).toBe(
      false,
    );
    expect(canSubmitDisposition({ state: "investigating", note: "chasing", reviewDate: "" })).toBe(
      true,
    );
  });

  it("will not submit an accepted risk with no review date", () => {
    expect(
      canSubmitDisposition({ state: "accepted_risk", note: "known tag", reviewDate: "" }),
    ).toBe(false);
    expect(
      canSubmitDisposition({
        state: "accepted_risk",
        note: "known tag",
        reviewDate: "2026-11-01",
      }),
    ).toBe(true);
  });

  it("knows which states still need attention", () => {
    expect(isOpen("open")).toBe(true);
    expect(isOpen("investigating")).toBe(true);
    expect(isOpen("resolved_removed")).toBe(false);
    expect(isOpen("accepted_risk")).toBe(false);
  });

  it("labels every state the server can return", () => {
    for (const state of [
      "open",
      "investigating",
      "resolved_authorised",
      "resolved_removed",
      "accepted_risk",
    ]) {
      expect(stateLabel(state)).not.toBe(state);
    }
    // An unknown state shows itself rather than blanking — a silent gap here would hide a
    // state the server had started returning.
    expect(stateLabel("something_new")).toBe("something_new");
  });
});

describe("presentation", () => {
  it("states the retention window in units an operator reads", () => {
    expect(retentionLabel(396)).toBe("13 months");
    expect(retentionLabel(365)).toBe("1 year");
    expect(retentionLabel(730)).toBe("2 years");
    expect(retentionLabel(30)).toBe("1 month");
  });

  it("splits the figure from its unit, and the one-line form is composed from the split", () => {
    // The panel sets the NUMBER in the display face and the unit in the UI face, so the two
    // have to be separable. Composing retentionLabel from them is what stops the split form
    // and the sentence form from ever disagreeing (John, 2026-08-04).
    for (const days of [396, 365, 730, 30, 1, 0]) {
      expect(retentionLabel(days)).toBe(`${retentionAmount(days)} ${retentionUnit(days)}`);
    }
    expect(retentionAmount(396)).toBe(13);
    expect(retentionUnit(396)).toBe("months");
    expect(retentionAmount(365)).toBe(1);
    expect(retentionUnit(365)).toBe("year");
    expect(retentionUnit(730)).toBe("years");
    expect(retentionUnit(30)).toBe("month");
  });

  it("dates the export filename", () => {
    expect(exportFilename("2026-08-03T14:53:52.526589+00:00")).toBe(
      "payment-script-evidence-2026-08-03.txt",
    );
    expect(exportFilename("")).toBe("payment-script-evidence-export.txt");
  });
});
