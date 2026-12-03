import { describe, expect, it } from "vitest";

import { joinWordmark, wordmarkFrom } from "./site-name";

describe("joinWordmark", () => {
  it("joins the two halves with a single space", () => {
    expect(joinWordmark("Bloom", "Integrated Health")).toBe("Bloom Integrated Health");
  });

  // The regression that matters most: every instance built before site_subtitle existed,
  // and every one whose operator never set it, must render exactly as it did before.
  it("degrades to the title alone, with no trailing separator", () => {
    expect(joinWordmark("Ember & Rye", null)).toBe("Ember & Rye");
    expect(joinWordmark("Ember & Rye", undefined)).toBe("Ember & Rye");
    expect(joinWordmark("Ember & Rye", "")).toBe("Ember & Rye");
  });

  // A subtitle set to spaces is "unset" typed badly, not a subtitle. Without the trim the
  // footer would print "Ember & Rye " and nothing would ever look wrong enough to report.
  it("treats a whitespace-only subtitle as unset", () => {
    expect(joinWordmark("Ember & Rye", "   ")).toBe("Ember & Rye");
  });

  it("trims both halves rather than trusting the stored value", () => {
    expect(joinWordmark("  Bloom  ", "  Integrated Health  ")).toBe("Bloom Integrated Health");
  });

  it("never emits a leading separator when the title is missing", () => {
    expect(joinWordmark("", "Integrated Health")).toBe("Integrated Health");
    expect(joinWordmark(null, null)).toBe("");
  });
});

describe("wordmarkFrom", () => {
  it("prefers the editable Site Title over the env fallback", () => {
    expect(wordmarkFrom({ site_title: "Bloom", site_subtitle: "Integrated Health" }, "Scaffolded")).toBe(
      "Bloom Integrated Health",
    );
  });

  // "Site Title = one source": env is the fallback, never a second name.
  it("falls back to the env name when the Site Title is unset", () => {
    expect(wordmarkFrom({ site_title: null, site_subtitle: null }, "Scaffolded Name")).toBe(
      "Scaffolded Name",
    );
    expect(wordmarkFrom(null, "Scaffolded Name")).toBe("Scaffolded Name");
  });

  // A blank-but-present title is the shape a settings row takes after an operator clears
  // the field. It must fall back, not resolve to the subtitle alone.
  it("falls back when the Site Title is present but blank", () => {
    expect(wordmarkFrom({ site_title: "   ", site_subtitle: "Integrated Health" }, "Scaffolded")).toBe(
      "Scaffolded Integrated Health",
    );
  });
});
