// Rendering an event's calendar moment (ECOM-FRESH-M2e). Pure, so it tests without a
// browser — and the timezone behaviour genuinely needs testing, because getting it wrong
// looks exactly like real data rather than a bug.

import { describe, expect, it } from "vitest";

import {
  formatEventStart,
  instantToZonedInput,
  zonedInputToInstant,
} from "./event-time";

// 2026-08-15T19:00 Pacific = 02:00 UTC the next day. The whole point of the feature is
// that these two are the same instant and only one of them is what the visitor should
// read on a Pacific site.
const PACIFIC_7PM_AS_UTC = "2026-08-16T02:00:00Z";

describe("the site timezone decides whose 7pm it is", () => {
  it("renders the site's local hour, not the server's", () => {
    const out = formatEventStart(PACIFIC_7PM_AS_UTC, "America/Los_Angeles");
    expect(out.label).toContain("7:00 PM");
    expect(out.label).toContain("August 15, 2026");
    expect(out.unzoned).toBe(false);
  });

  it("renders a different hour for a different site", () => {
    // Same stored instant, two sites — proving the label is a function of the zone and
    // not of the stored string.
    const ny = formatEventStart(PACIFIC_7PM_AS_UTC, "America/New_York");
    expect(ny.label).toContain("10:00 PM");
    expect(ny.label).toContain("August 15, 2026");
  });

  it("handles a DST boundary, which is why an IANA NAME is required", () => {
    // January is PST (-8); August is PDT (-7). A site that had stored a fixed "-08:00"
    // offset instead of a zone name would be an hour wrong for one of these.
    const january = formatEventStart(
      "2026-01-16T03:00:00Z",
      "America/Los_Angeles",
    );
    const august = formatEventStart(
      "2026-08-16T02:00:00Z",
      "America/Los_Angeles",
    );
    expect(january.label).toContain("7:00 PM");
    expect(august.label).toContain("7:00 PM");
  });
});

describe("an unconfigured timezone fails honestly (AC-M2e.07)", () => {
  it("still renders the time, and flags that the zone is unknown", () => {
    // Showing nothing makes the page useless; showing a bare local-looking hour that is
    // silently wrong is worse. Rendering UTC and SAYING so is the honest third option.
    const out = formatEventStart(PACIFIC_7PM_AS_UTC, null);
    expect(out.label).toContain("2:00 AM");
    expect(out.unzoned).toBe(true);
  });

  it("treats an empty or whitespace zone as unset, not as a zone named ''", () => {
    for (const zone of ["", "   "]) {
      expect(formatEventStart(PACIFIC_7PM_AS_UTC, zone).unzoned).toBe(true);
    }
  });

  it("falls back rather than throwing on an unknown zone name", () => {
    // The backend validates on write, so this is defence in depth — but a storefront
    // page must never 500 because a setting is mistyped.
    const out = formatEventStart(PACIFIC_7PM_AS_UTC, "Mars/Olympus_Mons");
    expect(out.unzoned).toBe(true);
    expect(out.label).not.toBe("");
  });
});

describe("the machine value is the instant, untouched by presentation", () => {
  it("round-trips to the same moment whatever the display zone", () => {
    const a = formatEventStart(PACIFIC_7PM_AS_UTC, "America/Los_Angeles");
    const b = formatEventStart(PACIFIC_7PM_AS_UTC, "Australia/Sydney");
    expect(a.machine).toBe(b.machine);
    expect(new Date(a.machine).toISOString()).toBe("2026-08-16T02:00:00.000Z");
  });

  it("says nothing at all for an unparseable stored value", () => {
    // Never "Invalid Date" on a public page.
    expect(formatEventStart("not-a-date", "UTC").label).toBe("");
  });
});

describe("editing an event's time in the SITE's zone (the 2026-07-30 defect)", () => {
  // The bug: `datetime-local` has no zone, so a browser in New York rendered a Pacific
  // site's 7:00 PM event as "10:00 PM" while the public page said 7:00 PM. The field's
  // hint claimed "the site's local clock", which made it a lie — and an author who typed
  // 7:00 would have published 4:00.
  const PACIFIC_7PM_AS_UTC = "2026-08-16T02:00:00Z";

  it("renders the stored instant as the SITE's wall clock", () => {
    expect(instantToZonedInput(PACIFIC_7PM_AS_UTC, "America/Los_Angeles")).toBe(
      "2026-08-15T19:00",
    );
  });

  it("reads a typed wall clock back as the right instant", () => {
    expect(zonedInputToInstant("2026-08-15T19:00", "America/Los_Angeles")).toBe(
      PACIFIC_7PM_AS_UTC.replace("Z", ".000Z"),
    );
  });

  it("round-trips exactly", () => {
    const zone = "America/Los_Angeles";
    const back = zonedInputToInstant(
      instantToZonedInput(PACIFIC_7PM_AS_UTC, zone),
      zone,
    );
    expect(new Date(back!).toISOString()).toBe(
      new Date(PACIFIC_7PM_AS_UTC).toISOString(),
    );
  });

  it("is DST-correct on both sides of a transition", () => {
    // The two-pass offset resolution exists for this: a single pass converts an hour
    // wrong near a transition, a bug that would surface twice a year and read as a typo.
    const zone = "America/Los_Angeles";
    expect(instantToZonedInput("2026-01-16T03:00:00Z", zone)).toBe(
      "2026-01-15T19:00",
    ); // PST
    expect(instantToZonedInput("2026-08-16T02:00:00Z", zone)).toBe(
      "2026-08-15T19:00",
    ); // PDT
    expect(zonedInputToInstant("2026-01-15T19:00", zone)).toBe(
      "2026-01-16T03:00:00.000Z",
    );
    expect(zonedInputToInstant("2026-08-15T19:00", zone)).toBe(
      "2026-08-16T02:00:00.000Z",
    );
  });

  it("agrees with what the PUBLIC page will show", () => {
    // The property that actually matters: the hour an author sets is the hour a visitor
    // reads. Asserted across the two functions rather than within one.
    const zone = "America/Los_Angeles";
    const typed = "2026-08-15T19:00";
    const stored = zonedInputToInstant(typed, zone)!;
    expect(formatEventStart(stored, zone).label).toContain("7:00 PM");
  });

  it("falls back to the browser clock when no zone is configured", () => {
    // The only thing left to use — and the field hint says so rather than claiming a
    // site clock it cannot honour.
    const out = zonedInputToInstant("2026-08-15T19:00", null);
    expect(out).not.toBeNull();
    expect(instantToZonedInput(out!, null)).toBe("2026-08-15T19:00");
  });

  it("returns null for an empty or unparseable input", () => {
    for (const bad of ["", "   ", "not-a-date"]) {
      expect(zonedInputToInstant(bad, "America/Los_Angeles")).toBeNull();
    }
  });
});
