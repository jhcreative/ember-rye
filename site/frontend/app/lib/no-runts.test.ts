import { describe, expect, it } from "vitest";
import {
  NBSP,
  QUOTE_TIE_CAP,
  TIE_CAP,
  tieRunTexts,
  tieRuns,
  tieTail,
} from "./no-runts";

// BACKLOG-0512 — the renderer's half of no runts (PQ-5e): the last three words travel together, two when three would
// run past the cap; nothing else in the text changes. `~` marks a no-break space in the expectations.

const show = (s: string | null) =>
  s === null ? null : s.replaceAll(NBSP, "~");

describe("tieTail", () => {
  it("ties the last three words with no-break spaces, the words unchanged", () => {
    const out = tieTail("We melt it into something new for you.");
    expect(show(out)).toBe("We melt it into something new~for~you.");
    expect(out.replaceAll(NBSP, " ")).toBe(
      "We melt it into something new for you.",
    );
  });

  it("ties two when three run past the cap, and none when two do", () => {
    expect(
      show(tieTail("we said it all out loud at last.", QUOTE_TIE_CAP)),
    ).toBe("we said it all out loud~at~last.");
    expect(show(tieTail("a long tail of incomprehensibilities"))).toBe(
      "a long tail of~incomprehensibilities",
    );
    expect(show(tieTail("the words keep unbelievably extraordinary", 18))).toBe(
      "the words keep unbelievably extraordinary",
    );
  });

  it("needs a word before the tail: three words tie two, two words tie none", () => {
    expect(show(tieTail("How we help"))).toBe("How we~help");
    expect(tieTail("About us")).toBe("About us");
    expect(tieTail("Hello")).toBe("Hello");
    expect(tieTail("")).toBe("");
  });

  it("keeps trailing whitespace, and never ties across a line break, a tab or a double space", () => {
    expect(show(tieTail("one two three four  "))).toBe("one two~three~four  ");
    expect(show(tieTail("one two\nthree four"))).toBe("one two\nthree~four");
    expect(show(tieTail("one two  three four"))).toBe("one two  three~four");
    expect(show(tieTail("one\ttwo three"))).toBe("one\ttwo~three");
  });

  it("counts an existing no-break space as part of a word", () => {
    expect(show(tieTail(`pay 40${NBSP}USD for one ring`))).toBe(
      "pay 40~USD for~one~ring",
    );
  });

  it("holds the caps the e2e measured at 320", () => {
    expect(TIE_CAP).toBe(24);
    expect(QUOTE_TIE_CAP).toBe(18);
  });
});

describe("tieRunTexts / tieRuns (a block's inline runs)", () => {
  it("ties across runs, a link's words included", () => {
    expect(
      tieRunTexts(["you can read ", "how the check works", "."]).map(show),
    ).toEqual(["you can read ", "how the~check~works", "."]);
    expect(
      tieRunTexts(["Rockstar Woman", " helps <amplify>."]).map(show),
    ).toEqual(["Rockstar Woman", "~helps~<amplify>."]);
  });

  it("joins a run's trailing space to the next run's word", () => {
    expect(tieRunTexts(["Read the ", "guide"]).map(show)).toEqual([
      "Read the~",
      "guide",
    ]);
  });

  it("a citation atom (null) joins the word it touches", () => {
    expect(tieRunTexts(["a claim that holds up", null]).map(show)).toEqual([
      "a claim that~holds~up",
      null,
    ]);
  });

  it("copies changed runs, passes the rest through, and never mutates its input", () => {
    const runs = [
      { type: "text", text: "Read the " },
      { type: "text", text: "guide", href: "/g" },
      { type: "cite", cite_id: "c1" },
    ];
    const frozen = JSON.stringify(runs);
    const out = tieRuns(runs)!;
    expect(JSON.stringify(runs)).toBe(frozen);
    expect(out[0]).not.toBe(runs[0]);
    expect(out[1]).toBe(runs[1]);
    expect(out[2]).toBe(runs[2]);
    expect(show(out[0].text!)).toBe("Read the~");
    expect(tieRuns(undefined)).toBeUndefined();
  });

  it("ties plain heading runs (no type) too", () => {
    expect(
      show(tieRuns([{ text: "Why the last line matters" }])![0].text),
    ).toBe("Why the last~line~matters");
  });
});
