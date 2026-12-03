import { describe, it, expect } from "vitest";

import { renderBlockquote } from "./blockquote-render";
import type { components } from "./api/types.gen";

type BlockquoteBlock = components["schemas"]["BlockquoteBlock"];

const quote = (over: Partial<BlockquoteBlock> = {}): BlockquoteBlock => ({
  type: "blockquote",
  quote: "Design is how it works.",
  attribution: null,
  source: null,
  source_url: null,
  background: "plain",
  background_media_id: null,
  ...over,
});

describe("renderBlockquote (BLOCKS-11)", () => {
  it("renders a semantic figure/blockquote; anonymous quote has no figcaption (AC-3)", () => {
    const html = renderBlockquote(quote());
    expect(html).toContain('<figure class="tlr-quote" data-bg="plain">');
    expect(html).toContain('<div class="tlr-quote-inner">');
    // BACKLOG-0512: the last three words tied with no-break spaces.
    expect(html).toContain('<blockquote class="tlr-quote-text">Design is how\u00a0it\u00a0works.</blockquote>');
    expect(html).not.toContain("<figcaption");
    expect(html).not.toContain("tlr-quote-bg-img"); // no backdrop for a plain background
  });

  it("carries the background preset as data-bg (BLOCKS-11 background)", () => {
    expect(renderBlockquote(quote({ background: "primary" }))).toContain(
      '<figure class="tlr-quote" data-bg="primary">',
    );
  });

  it("emits a decorative backdrop img for an image background", () => {
    const html = renderBlockquote(quote({ background: "image", background_media_id: "m1" }));
    expect(html).toContain('data-bg="image"');
    expect(html).toContain(
      '<img class="tlr-quote-bg-img" src="/api/media/m1?w=900" alt="" loading="lazy" decoding="async" />',
    );
  });

  it("omits the backdrop when an image background has no media (honest degrade)", () => {
    const html = renderBlockquote(quote({ background: "image", background_media_id: null }));
    expect(html).toContain('data-bg="image"');
    expect(html).not.toContain("tlr-quote-bg-img");
  });

  it("escapes the quote text — a <script> renders inert (AC-4)", () => {
    const html = renderBlockquote(quote({ quote: "<script>alert(1)</script>" }));
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("shows the attribution row only when set, with <cite> for the source (AC-3)", () => {
    const html = renderBlockquote(quote({ attribution: "John Hiemstra", source: "Founder, JHC" }));
    expect(html).toContain('<figcaption class="tlr-quote-cite">John Hiemstra, <cite>Founder, JHC</cite></figcaption>');
  });

  it("renders attribution alone (no source) without a <cite>", () => {
    const html = renderBlockquote(quote({ attribution: "Anon" }));
    expect(html).toContain('<figcaption class="tlr-quote-cite">Anon</figcaption>');
    // BACKLOG-0553 (PQ-34): the attribution never opens with a dash.
    expect(html).not.toMatch(/tlr-quote-cite">[—–-]/);
    expect(html).not.toContain("<cite>");
  });

  it("links an https source in a new tab with the tab-nabbing guard + cite attr (AC-5)", () => {
    const html = renderBlockquote(
      quote({ source: "JHC", source_url: "https://johnhiemstra.com" }),
    );
    expect(html).toContain('<blockquote class="tlr-quote-text" cite="https://johnhiemstra.com">');
    expect(html).toContain(
      '<a href="https://johnhiemstra.com" target="_blank" rel="noopener noreferrer"><cite>JHC</cite></a>',
    );
  });

  it("keeps an internal source link same-tab, no target/rel (AC-5)", () => {
    const html = renderBlockquote(quote({ source: "About", source_url: "/about" }));
    expect(html).toContain('cite="/about"');
    expect(html).toContain('<a href="/about"><cite>About</cite></a>');
    expect(html).not.toContain("target=");
  });

  it("fails an unsafe source_url closed — no link, no cite attr (AC-5)", () => {
    const html = renderBlockquote(
      quote({ source: "Bad", source_url: "javascript:alert(1)" }),
    );
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("<a ");
    expect(html).not.toContain(" cite=");
    // The source text still renders (as an unlinked <cite>), honest-empty on the link only.
    expect(html).toContain("<cite>Bad</cite>");
  });

  it("is honest-empty when the quote is blank (AC-2 render backstop)", () => {
    expect(renderBlockquote(quote({ quote: "" }))).toBe("");
    expect(renderBlockquote(quote({ quote: "   " }))).toBe("");
  });
});
