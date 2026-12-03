import { describe, it, expect } from "vitest";

import { renderCitations, splitCiteAuthors } from "./citations-render";
import type { components } from "./api/types.gen";

type CitationsBlock = components["schemas"]["CitationsBlock"];
type Citation = components["schemas"]["Citation"];

const cite = (over: Partial<Citation> = {}): Citation => ({
  type: "citation",
  cid: "abc123",
  title: "Smith 2024",
  url: null,
  note: null,
  ...over,
});

const block = (citations: Citation[]): CitationsBlock => ({ type: "citations", citations });

describe("renderCitations (BLOCKS-09)", () => {
  it("renders a numbered <ol> inside a collapsed disclosure, each li anchored by cid", () => {
    const html = renderCitations(block([cite(), cite({ cid: "def456", title: "Jones 2023" })]));
    expect(html).toContain("data-tlr-disclosure");
    expect(html).not.toContain(" open>");
    expect(html).toContain('<ol class="tlr-cite-list">');
    expect(html).toContain('<li class="tlr-cite-item" id="cite-abc123">');
    expect(html).toContain('<li class="tlr-cite-item" id="cite-def456">');
  });

  it("links an https source in a new tab with the tab-nabbing guard", () => {
    const html = renderCitations(block([cite({ url: "https://example.com/p" })]));
    expect(html).toContain('<a href="https://example.com/p" target="_blank" rel="noopener noreferrer">Smith 2024</a>');
  });

  it("fails an unsafe url closed — title renders as plain text, no live source <a>", () => {
    const html = renderCitations(block([cite({ url: "javascript:alert(1)" })]));
    expect(html).not.toContain("javascript:");
    // The TITLE is not wrapped in an anchor (a back-arrow <a class="tlr-cite-back"> is still
    // present — that's the BLOCKS-10 back-link, not the source link).
    expect(html).not.toContain("Smith 2024</a>");
    expect(html).not.toContain('<a href="javascript');
    expect(html).toContain("Smith 2024");
  });

  it("drops empty-title citations and is honest-empty when none remain", () => {
    expect(renderCitations(block([cite({ title: "" }), cite({ title: "  " })]))).toBe("");
  });

  it("renders an optional note and escapes author text", () => {
    const html = renderCitations(block([cite({ title: "<b>x</b>", note: "p. 12" })]));
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(html).toContain('<span class="tlr-cite-note">p. 12</span>');
  });
});

// BACKLOG-0123 (the live half) — a source the body never references gets no back-arrow: a
// link to an anchor that will not exist is a dangling jump, not an inert one.
it("emits the back-arrow only for sources the page references, when told which", () => {
  const html = renderCitations(
    block([cite({ cid: "used", title: "Used 2024" }), cite({ cid: "unused", title: "Unused 2024" })]),
    new Map([["used", 1], ["unused", 2]]),
    new Set(["used"]),
  );
  expect(html).toContain('href="#cite-ref-used"');
  expect(html).not.toContain('href="#cite-ref-unused"');
  // Standalone (no body to consult) keeps every arrow, as before.
  expect(renderCitations(block([cite({ cid: "unused", title: "U" })]))).toContain('href="#cite-ref-unused"');
});

// John, 2026-09-23: "reduce link to just the author names, so just they are clickable and the rest
// is not blue … for better readability". The link sits on the Vancouver author list; the rest of the
// entry is plain text. A title with no author list keeps the whole-title link — we never guess.
describe("the source link sits on the authors only", () => {
  it("splits at the first '. ' — the end of a Vancouver author list", () => {
    expect(splitCiteAuthors("El Gendy SN, El Sayed AM. A review of jojoba. J Am Oil Chem Soc. 2023")).toEqual({
      authors: "El Gendy SN, El Sayed AM",
      rest: ". A review of jojoba. J Am Oil Chem Soc. 2023",
    });
    expect(splitCiteAuthors("Mijaljica D, Spada F, et al. Skin lipids. Prog Lipid Res. 2024")?.authors).toBe(
      "Mijaljica D, Spada F, et al",
    );
    expect(splitCiteAuthors("Link JHF. Enum. Hort. Berol. Alt. 2: 386 (1822)")?.authors).toBe("Link JHF");
  });

  it("returns null for a title with no author list, so the whole title stays the link", () => {
    expect(splitCiteAuthors("Smith 2024")).toBeNull();
    expect(splitCiteAuthors(". leading period")).toBeNull();
  });

  it("renders the authors inside the <a> and the rest after it, both escaped", () => {
    const html = renderCitations(
      block([cite({ title: "Lin TK, Zhong L. Barrier repair <review>. Int J Mol Sci. 2017", url: "https://doi.org/10.3390/x" })]),
    );
    expect(html).toContain(
      '<a class="tlr-cite-authors" href="https://doi.org/10.3390/x" target="_blank" rel="noopener noreferrer">Lin TK, Zhong L</a>. Barrier repair &lt;review&gt;. Int J Mol Sci. 2017',
    );
  });

  it("does not split a title that has no link — there is nothing to move", () => {
    const html = renderCitations(block([cite({ title: "Lin TK. Barrier repair. 2017", url: null })]));
    expect(html).not.toContain("tlr-cite-authors");
    expect(html).toContain("Lin TK. Barrier repair. 2017");
  });
});
