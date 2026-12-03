import { describe, expect, it } from "vitest";

import { sanitizePaste } from "./section-paste";
import { INLINE_MARKS, type Inline, type Paragraph } from "./section-model";
import { isHrefSafe } from "./href-client";

// sanitizePaste NEVER emits a cite atom (paste produces only text runs), so its output
// runs are always plain `Inline` — narrow the RichInline union for these assertions.
const textRuns = (p: Paragraph): Inline[] => (p.inlines ?? []) as Inline[];

// AC-2 / AC-3 / AC-10 — the airtight-constraint gate (ADR-0022 + the ADR-0024
// C-pivot). The §2.3 paste corpus is the load-bearing, exhaustive security net Orly
// reviews first: every input, run through the pure sanitizer, must yield ONLY
// allowed shape. Under the C-pivot the output is `Paragraph[]` — EVERY pasted block,
// including a pasted <h2>/<h3>, flattens to a paragraph, so paste can never mint a
// heading (AC-10). The inline half: the only marks are {strong, em} and the only
// surviving href passes the shared allow-list. These assertions are total: the
// allowed shape survives AND nothing disallowed can enter (no node type other than
// `p`, no mark outside the vocabulary, no unsafe href, no live tag re-materialised).

// Read from the vocabulary CONSTANT, not a literal set — so a mark added to the model
// without a decision here cannot quietly widen what this gate accepts.
const ALLOWED_MARKS = new Set<string>(INLINE_MARKS); // {strong, em}

/** The total airtight invariant asserted on EVERY corpus output. Under the C-pivot
 *  the closed node set collapsed to exactly `p` (a pasted heading keeps its text,
 *  loses its level), so the type guard is `=== "p"`. */
function assertAirtight(nodes: Paragraph[]): void {
  for (const node of nodes) {
    // 1) Paste produces paragraphs ONLY — never an h2/h3/figure (AC-10).
    expect(node.type).toBe("p");
    for (const run of textRuns(node)) {
      // 2) text is a plain string (data, never markup); no node smuggled in.
      expect(typeof run.text).toBe("string");
      // 3) Every mark is in the allowed set — no colour/underline/size mark.
      for (const m of run.marks ?? []) expect(ALLOWED_MARKS.has(m)).toBe(true);
      // 4) Any surviving href passed the shared allow-list (no smuggled scheme).
      if (run.href) expect(isHrefSafe(run.href)).toBe(true);
    }
  }
}

/** Flatten a sanitized tree to a single plain-text string (marks/links dropped). */
function plain(nodes: Paragraph[]): string {
  return nodes.map((n) => textRuns(n).map((i) => i.text).join("")).join("\n");
}

/** All runs across all nodes (for mark/href assertions). */
function runs(nodes: Paragraph[]): Inline[] {
  return nodes.flatMap((n) => textRuns(n));
}

describe("AC-2 paste corpus — airtight constraint (§2.3)", () => {
  it("P1 — Word fragment: font-weight:700 span → strong; mso/o:p stripped", () => {
    const html =
      "<o:p></o:p><span style='mso-fareast-language:EN-US;font-weight:700'>bold</span> plain";
    const out = sanitizePaste(html);
    assertAirtight(out);
    expect(plain(out)).toContain("bold");
    expect(plain(out)).toContain("plain");
    // the styled-bold span carries strong; the plain text does not.
    const bolded = runs(out).filter((r) => r.marks?.includes("strong"));
    expect(bolded.map((r) => r.text).join("")).toContain("bold");
    // no mso/o:p leakage as a node or as literal text
    expect(plain(out)).not.toContain("o:p");
    expect(plain(out)).not.toContain("mso");
  });

  it("P2 — Google-Docs over-bold trap: <b style=normal> wrapper is NOT bold", () => {
    // The classic GDocs export: an outer <b style="font-weight:normal"> wrapper
    // around the whole selection, with the real bold as an inner 700 span.
    const html =
      '<b style="font-weight:normal" id="docs-internal-guid-x">' +
      'regular <span style="font-weight:700">strong</span> regular</b>';
    const out = sanitizePaste(html);
    assertAirtight(out);
    const bolded = runs(out).filter((r) => r.marks?.includes("strong"));
    const notBold = runs(out).filter((r) => !r.marks?.includes("strong"));
    // ONLY the inner 700 span is bold — the wrapper must NOT over-bold "regular".
    expect(bolded.map((r) => r.text).join("")).toBe("strong");
    expect(notBold.map((r) => r.text).join("")).toContain("regular");
  });

  it("P3 — full HTML document: only body text survives; head/style/doctype gone", () => {
    const html =
      "<!DOCTYPE html><html><head><title>T</title><style>.x{color:red}</style></head>" +
      "<body><p>Hello body</p></body></html>";
    const out = sanitizePaste(html);
    assertAirtight(out);
    expect(plain(out)).toBe("Hello body");
    expect(plain(out)).not.toContain("color:red");
    expect(plain(out)).not.toContain("T");
  });

  it("P4 — <script> dropped with content; sibling text survives, not executed", () => {
    const out = sanitizePaste("<script>alert(1)</script>hello");
    assertAirtight(out);
    expect(plain(out)).toBe("hello");
    // the script text must NOT survive even as inert text.
    expect(plain(out)).not.toContain("alert");
  });

  it("P5 — table flattens to cell text 'a b'; no table/row/cell nodes", () => {
    const out = sanitizePaste("<table><tr><td>a</td><td>b</td></tr></table>");
    assertAirtight(out);
    expect(plain(out).replace(/\s+/g, " ").trim()).toBe("a b");
  });

  it("P6 — <img> flattens; no figure node from paste", () => {
    const out = sanitizePaste('text <img src="x.png" alt="y"> more');
    assertAirtight(out);
    // no figure node EVER from paste (figures are an explicit insert, BLOCKS-04).
    expect(out.every((n) => n.type === "p")).toBe(true);
    expect(plain(out)).toContain("text");
    expect(plain(out)).toContain("more");
  });

  it("P7 — list items flatten to paragraph text; no ul/li nodes", () => {
    const out = sanitizePaste("<ul><li>one</li><li>two</li></ul>");
    assertAirtight(out);
    const text = plain(out);
    expect(text).toContain("one");
    expect(text).toContain("two");
    // every node is a paragraph — never a list node.
    expect(out.every((n) => n.type === "p")).toBe(true);
  });

  it("P8 — colour flattens; bold and italic survive as strong/em", () => {
    // REVISED 2026-08-01: italic joined the mark vocabulary, so `<em>` now survives as a
    // mark rather than flattening. The rest of P8's point is unchanged and is the half
    // that still matters — a `style` that is merely PRESENTATIONAL (colour here, and
    // equally underline or size) carries no mark, because it names an appearance rather
    // than a meaning and there is no vocabulary entry for it to land in.
    const html =
      '<em>italic</em> and <span style="color:red">red</span> and <b>bold</b>';
    const out = sanitizePaste(html);
    assertAirtight(out);
    const bolded = runs(out).filter((r) => r.marks?.includes("strong"));
    expect(bolded.map((r) => r.text).join("")).toBe("bold");
    const italicRun = runs(out).find((r) => r.text.includes("italic"));
    expect(italicRun?.marks ?? []).toEqual(["em"]);
    const redRun = runs(out).find((r) => r.text.includes("red"));
    expect(redRun?.marks ?? []).toEqual([]);
  });

  it("P9 — typed literal <b>hi</b> is escaped text, not a bold run (AC-3)", () => {
    // When the clipboard payload is PLAIN TEXT containing the literal characters
    // "<b>hi</b>" (a user typed it), it must become literal text, not a bold run.
    // Plain-text paste carries no tags as HTML; we model it as entity-escaped text.
    const out = sanitizePaste("&lt;b&gt;hi&lt;/b&gt;");
    assertAirtight(out);
    expect(plain(out)).toBe("<b>hi</b>");
    expect(runs(out).every((r) => (r.marks ?? []).length === 0)).toBe(true);
  });

  it("P10 — <h1> flattens to a paragraph; no h1 ever enters (page owns it)", () => {
    const out = sanitizePaste("<h1>Big</h1>");
    assertAirtight(out);
    expect(plain(out)).toBe("Big");
    expect(out.every((n) => n.type === "p")).toBe(true);
  });

  it("P11 — a pasted <h2>/<p> ALL flatten to paragraphs (C-pivot AC-10, no 2nd heading)", () => {
    // Pre-C this kept the <h2> as a heading node; under ADR-0024 paste can never
    // mint a heading, so both blocks become paragraphs — the text survives, the
    // level is lost.
    const out = sanitizePaste("<h2>Heading</h2><p>Body</p>");
    assertAirtight(out);
    expect(out.map((n) => n.type)).toEqual(["p", "p"]);
    expect(plain(out)).toBe("Heading\nBody");
  });

  it("P12 — javascript: href dropped; text kept; no unsafe href survives", () => {
    const out = sanitizePaste('<a href="javascript:alert(1)">x</a>');
    assertAirtight(out);
    expect(plain(out)).toBe("x");
    // the run carries NO href (the unsafe link was dropped).
    expect(runs(out).every((r) => r.href == null)).toBe(true);
  });

  it("P13 — safe https href survives as the one inline-link path", () => {
    const out = sanitizePaste('<a href="https://ok/p">x</a>');
    assertAirtight(out);
    const linked = runs(out).find((r) => r.href);
    expect(linked?.href).toBe("https://ok/p");
    expect(linked?.text).toBe("x");
  });

  it("P14 — empty / whitespace / <p></p> → a single empty p, never an error", () => {
    for (const input of ["", "   ", "<p></p>", "\n\t"]) {
      const out = sanitizePaste(input);
      assertAirtight(out);
      expect(out).toHaveLength(1);
      expect(out[0].type).toBe("p");
      expect(out[0].inlines ?? []).toEqual([]);
    }
  });
});

// XSS-via-paste — the §2.1 corpus tail applied at the PASTE edge: a hostile
// fragment must never re-materialise a live tag or smuggle a mark/href in. The
// renderer (BLOCKS-02) re-escapes on output; here we prove the STORED tree is
// already inert (defense at the authoring edge too).
describe("AC-2 XSS-via-paste — no live tag / smuggled mark or href enters", () => {
  const xss: [string, string][] = [
    ["X1 script", "<script>alert(1)</script>"],
    ["X2 img onerror", '<img src=x onerror=alert(1)>'],
    ["X8 attr breakout", '"><script>alert(1)</script>'],
    ["X10 node breakout", "</p><script>alert(1)</script><p>"],
    ["X13 control+script", " <script>alert(1)</script>safe"],
    ["X14 fullwidth lookalike", "＜script＞alert(1)＜/script＞"],
    ["onmouseover injection", '" onmouseover="alert(1)'],
  ];
  it.each(xss)("%s — flattens, no live script/handler survives", (_label, input) => {
    const out = sanitizePaste(input);
    assertAirtight(out);
    const text = plain(out);
    // no run carries a mark or href from a hostile fragment, and the literal
    // "alert(1)" script body never survives as retained text from a <script>.
    expect(runs(out).every((r) => (r.marks ?? []).length === 0)).toBe(true);
    expect(runs(out).every((r) => r.href == null)).toBe(true);
    // a <script>'s content is gone; an injected handler is not an attribute.
    if (input.includes("<script>")) expect(text).not.toContain("alert(1)");
  });

  it("href breakout (H7) stays a single safe value — no second attribute smuggled", () => {
    // Even a hostile-SHAPED accepted href is stored as the literal value; the
    // renderer escapes it on emit. The sanitizer's job: it is still a SINGLE href
    // string that passed the allow-list, carrying no extra structure.
    const out = sanitizePaste('<a href="https://x/&quot;&gt;&lt;script&gt;">x</a>');
    assertAirtight(out);
    const linked = runs(out).find((r) => r.href);
    if (linked) {
      expect(linked.href!.startsWith("https://")).toBe(true);
      // the href is one opaque string — no node/mark fell out of it.
      expect(out.every((n) => n.type === "p")).toBe(true);
    }
  });
});

// ── Orly's integrity defects (BLOCKS-03 security review, 2026-06-22) ───────────
// Defects that sit INSIDE the paragraph+strong+safe-href envelope (so the airtight
// constraint never broke) but corrupt the "strong survives ONLY where source was
// bold" + P2 contracts, or honest clipboard fidelity. These are the named regression
// nets — a regression would otherwise be silent (handled-but-untested). F1/F2 are the
// merge-blocking pair; the rest pin intended behavior so it can't drift.
describe("AC-2 integrity — Orly F1/F2/F3 + foreign/encoded edges", () => {
  // F1 — over-bold leak: a `font-weight:NNN` substring in ANY non-`style` attribute
  // (data-*/title/class) must NOT make text bold. Only the `style` value can.
  it.each([
    ["F1 data-attr", '<span data-x="font-weight:900">plain</span>'],
    ["F1 title-attr", '<span title="font-weight:700">plain</span>'],
    ["F1 class-attr", '<span class="font-weight:700 lead">plain</span>'],
  ])("%s — font-weight outside style does NOT bold the text", (_label, html) => {
    const out = sanitizePaste(html);
    assertAirtight(out);
    expect(plain(out)).toContain("plain");
    // NOTHING is bold — the weight rode a non-style attribute.
    expect(runs(out).every((r) => !(r.marks ?? []).includes("strong"))).toBe(true);
  });

  // F2 — bold suppression: a decoy `font-weight:normal` in a non-style attribute
  // BEFORE a real `style="font-weight:700"` must NOT suppress the genuine bold.
  it("F2 — decoy font-weight:normal before a real style:700 still bolds", () => {
    const out = sanitizePaste(
      '<span data-x="font-weight:normal" style="font-weight:700">strong</span>',
    );
    assertAirtight(out);
    const bolded = runs(out).filter((r) => r.marks?.includes("strong"));
    expect(bolded.map((r) => r.text).join("")).toBe("strong");
  });

  // The reverse of P2 still holds with the precise reader: a real
  // style="font-weight:normal" overrides a semantic <b> (the GDocs wrapper), and a
  // decoy data-* weight cannot resurrect it.
  it("F1/F2 — explicit style:normal on <b> is not bold; a data-* weight can't override", () => {
    const out = sanitizePaste(
      '<b style="font-weight:normal" data-x="font-weight:900">regular</b>',
    );
    assertAirtight(out);
    expect(runs(out).every((r) => !(r.marks ?? []).includes("strong"))).toBe(true);
    expect(plain(out)).toContain("regular");
  });

  // F3 — a `>` inside a quoted attribute must not truncate the tag: the tag
  // tokenizes whole, output stays paragraphs, and the real safe href SURVIVES (it was
  // dropped before the quote-aware scan).
  it("F3 — '>' inside a quoted attr keeps the tag whole and the safe href survives", () => {
    const out = sanitizePaste('<a title="a>b" href="https://legit/safe">trusted link</a>');
    assertAirtight(out);
    expect(out.every((n) => n.type === "p")).toBe(true);
    const linked = runs(out).find((r) => r.href);
    expect(linked?.href).toBe("https://legit/safe");
    expect(linked?.text).toContain("trusted link");
    // No leaked markup remainder as literal text (the old desync symptom).
    expect(plain(out)).not.toContain('href=');
    expect(plain(out)).not.toContain('">');
  });

  // SVG / MathML foreign content: the HTML parser switches namespaces here, where a
  // naive sanitizer can be fooled. Our tokenizer treats every unknown tag as inert
  // (text-only, no structure, no mark), and drop-with-content covers <script>. Prove
  // text-only flatten and NO retained handler/script.
  it.each([
    ["svg+script", "<svg><script>alert(1)</script>hi</svg>"],
    ["svg onload", '<svg onload="alert(1)">vec</svg>'],
    ["math", "<math><mi>x</mi></math>"],
    ["foreignObject+b", "<svg><foreignObject><b>bold?</b></foreignObject></svg>"],
  ])("%s — foreign content flattens to text, no handler/script retained", (_label, html) => {
    const out = sanitizePaste(html);
    assertAirtight(out);
    const text = plain(out);
    expect(text).not.toContain("alert(1)");
    expect(text).not.toContain("onload");
    // <foreignObject><b> is still NOT bold by the foreign route — only recognised
    // HTML bold (<b>/<strong>/style weight) marks, and a smuggled handler never does.
    expect(runs(out).every((r) => r.href == null)).toBe(true);
  });

  // A real style="font-weight:700" carrying hostile CSS (expression()/url(javascript:))
  // must apply strong (the weight is genuine) but leak NOTHING else — CSS is not
  // content, only the font-weight signal is read.
  it("style with expression()/url(javascript:) riding font-weight:700 — bold only, no CSS leak", () => {
    const out = sanitizePaste(
      '<span style="font-weight:700;background:url(javascript:alert(1));width:expression(alert(1))">b</span>',
    );
    assertAirtight(out);
    expect(runs(out).filter((r) => r.marks?.includes("strong")).map((r) => r.text).join("")).toBe("b");
    const text = plain(out);
    expect(text).not.toContain("expression");
    expect(text).not.toContain("javascript");
    expect(text).not.toContain("url(");
  });

  // Entity-encoded / whitespace-embedded scheme: `javascript&#58;`, `&#x3a;`, and a
  // \t/\n-split scheme must still be REFUSED after decode (pin decode-then-allow-list,
  // the §2.2 rule). The text survives; no href is written.
  it.each([
    ["decimal entity colon", '<a href="javascript&#58;alert(1)">x</a>'],
    ["hex entity colon", '<a href="javascript&#x3a;alert(1)">x</a>'],
    ["tab-split scheme", '<a href="java\tscript:alert(1)">x</a>'],
    ["newline-split scheme", '<a href="java\nscript:alert(1)">x</a>'],
  ])("%s — decodes then fails the allow-list; no href written", (_label, html) => {
    const out = sanitizePaste(html);
    assertAirtight(out);
    expect(plain(out)).toContain("x");
    expect(runs(out).every((r) => r.href == null)).toBe(true);
  });

  // RTL override / zero-width: cleanText strips C0/C1 controls only. U+200B (zero-
  // width space) and U+202E (RTL override) are NOT C0/C1, so today they pass through
  // as text. Pin that INTENDED behavior: they are kept as inert characters (not a
  // smuggling vector here — they carry no markup, no mark, no href) and never produce
  // a node/mark. If a future change strips them, this test names the decision point.
  it("RTL/zero-width — kept as inert text, never a node/mark/href (pinned behavior)", () => {
    // U+200B zero-width space, U+202E right-to-left override — explicit escapes.
    const out = sanitizePaste("a​b‮c");
    assertAirtight(out);
    expect(runs(out).every((r) => (r.marks ?? []).length === 0)).toBe(true);
    expect(runs(out).every((r) => r.href == null)).toBe(true);
    // Output is a single allowed paragraph; the characters ride along as data.
    expect(out.every((n) => n.type === "p")).toBe(true);
    expect(plain(out)).toContain("a");
    expect(plain(out)).toContain("c");
  });
});

// ── Italic in the paste corpus (John, 2026-08-01) ─────────────────────────────
//
// Italic is recognised the SAME way bold is, and these are bold's own traps run one axis
// over. They matter because the two stacks are separate: a push or pop missing from one
// branch would leak emphasis across unrelated text, and the leak is invisible in the model
// until someone reads the page.

describe("italic — recognised exactly as bold is, and no more", () => {
  it("<i> and <em> both survive as the em mark", () => {
    const out = sanitizePaste("<i>one</i> and <em>two</em>");
    assertAirtight(out);
    const marked = runs(out).filter((r) => r.marks?.includes("em"));
    expect(marked.map((r) => r.text).join("|")).toBe("one|two");
  });

  it("font-style:italic on an arbitrary span marks its text (the Word/GDocs path)", () => {
    const out = sanitizePaste('<span style="font-style:italic">slanted</span> upright');
    assertAirtight(out);
    const marked = runs(out).find((r) => r.marks?.includes("em"));
    expect(marked?.text).toContain("slanted");
    const plainRun = runs(out).find((r) => r.text.includes("upright"));
    expect(plainRun?.marks ?? []).toEqual([]);
  });

  it("the over-italic wrapper trap: <i style='font-style:normal'> is NOT italic", () => {
    // The italic twin of P2. A wrapper that says it is not italic must not italicise the
    // whole selection — the explicit style wins over the tag.
    const out = sanitizePaste(
      '<i style="font-style:normal">regular <em>real</em> regular</i>',
    );
    assertAirtight(out);
    const marked = runs(out).filter((r) => r.marks?.includes("em"));
    expect(marked.map((r) => r.text).join("")).toBe("real");
  });

  it("F1 — a font-style in a NON-style attribute cannot italicise", () => {
    const out = sanitizePaste('<span data-x="font-style:italic" title="font-style:italic">plain</span>');
    assertAirtight(out);
    expect(runs(out).every((r) => !r.marks?.includes("em"))).toBe(true);
  });

  it("F2 — a decoy earlier in the attrs cannot suppress a real italic style", () => {
    const out = sanitizePaste('<span data-x="font-style:normal" style="font-style:italic">real</span>');
    assertAirtight(out);
    expect(runs(out).find((r) => r.text.includes("real"))?.marks).toEqual(["em"]);
  });

  it("italic does not leak past its close tag", () => {
    const out = sanitizePaste("<em>inside</em>outside");
    assertAirtight(out);
    expect(runs(out).find((r) => r.text.includes("outside"))?.marks ?? []).toEqual([]);
  });

  it("nested bold+italic yields BOTH marks on the inner run", () => {
    const out = sanitizePaste("<b>bold <i>both</i></b>");
    assertAirtight(out);
    const both = runs(out).find((r) => r.text.includes("both"));
    expect(both?.marks).toEqual(["strong", "em"]);
    const boldOnly = runs(out).find((r) => r.text.includes("bold "));
    expect(boldOnly?.marks).toEqual(["strong"]);
  });

  it("adjacent runs differing ONLY in italic are not merged into one", () => {
    // coalesceRuns compares the whole mark set. A bold-only test would merge these two and
    // the emphasis would vanish into the neighbouring run — silently.
    const out = sanitizePaste("<b>one</b><b><i>two</i></b>");
    assertAirtight(out);
    const marks = runs(out).map((r) => (r.marks ?? []).join("+"));
    expect(marks).toEqual(["strong", "strong+em"]);
  });

  it("a presentational style still carries no mark (underline stays plain)", () => {
    const out = sanitizePaste('<span style="text-decoration:underline">plain</span>');
    assertAirtight(out);
    expect(runs(out).every((r) => (r.marks ?? []).length === 0)).toBe(true);
  });
});
