// BACKLOG-0417 (code sample) and BACKLOG-0414 (small print) through the REAL page pipeline: the assembled body carries the
// escaped sample at its authored place, and the page's own markup is untouched by what the
// sample says. The render-page.server.test.ts harness, trimmed (content-composition-page's).

import { afterEach, describe, expect, it, vi } from "vitest";

import { renderPage } from "./render-page.server";
import type { components } from "./api/types.gen";

type PageRead = components["schemas"]["PageRead"];
type PageBlock = NonNullable<PageRead["blocks"]>[number];

function installFetch(page: PageRead) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/tags")) return new Response("[]", { status: 200 });
      if (url.includes("/api/site-settings")) return new Response("not found", { status: 404 });
      return new Response(JSON.stringify(page), { status: 200 });
    }),
  );
}

const page = (blocks: PageBlock[]): PageRead => ({
  id: "00000000-0000-0000-0000-000000000417",
  slug: "samples",
  title: "Samples",
  parent_slug: null,
  sort_order: 1,
  is_home: false,
  page_mode: "navigation",
  nav_area: "header",
  status: "published",
  created_at: "2026-10-04T00:00:00Z",
  updated_at: "2026-10-04T00:00:00Z",
  html: "",
  js: "",
  scss: "",
  content_mode: "blocks",
  blocks,
  layout: "child",
  hero_layout: "simple_text",
  feeds: [],
  galleries: [],
  children: [],
  tags: [],
});

const req = () => new Request("https://clienttest.example/samples");
const text = (t: string) => ({ type: "text" as const, text: t });
const cite = (cid: string) => ({ type: "cite" as const, cite_id: cid });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const section = (headline: string): PageBlock => ({
  type: "section",
  headline: { type: "h2", inlines: [{ text: headline }] },
  content: [{ type: "p", inlines: [text("Before the sample.")] }],
  keep_narrow: false,
});

describe("code sample (0417) — through the page pipeline", () => {
  const sample: PageBlock = {
    type: "code_sample",
    code: "<script>alert(1)</script>\n\tif (a && b) {}\n",
    language: "HTML",
    caption: "Shown, never run",
  };

  it("renders in place, escaped, whitespace verbatim; nothing it says becomes markup", async () => {
    installFetch(page([section("Intro"), sample]));
    const { html } = await renderPage("http://api", "samples", req());
    expect(html).toContain(
      '<figure class="tlr-code-sample"><span class="tlr-code-sample-lang">HTML</span>' +
        '<pre class="tlr-code-sample-pre" tabindex="0" role="region" aria-label="Shown, never run">' +
        "<code>&lt;script&gt;alert(1)&lt;/script&gt;\n\tif (a &amp;&amp; b) {}\n</code></pre>" +
        '<figcaption class="tlr-code-sample-caption">Shown, never run</figcaption></figure>',
    );
    expect(html).not.toContain("<script>alert(1)");
    expect(html.indexOf("Before the sample.")).toBeLessThan(html.indexOf("tlr-code-sample"));
  });
});

describe("small print (0414) — through the page pipeline", () => {
  const quote: PageBlock = {
    type: "blockquote",
    quote: "I slept through the night for the first time in a year.",
    background: "plain",
  };
  const small: PageBlock = {
    type: "smallprint",
    inlines: [text("One listener's experience, not a claim. "), { type: "cite", cite_id: "ref-1" }],
    marker: "claim-note",
  };
  const end: PageBlock = {
    type: "smallprint",
    inlines: [text("Not intended to diagnose, treat, or cure any disease.")],
    marker: "podcast-disclaimer",
  };
  const citations: PageBlock = {
    type: "citations",
    citations: [{ type: "citation", cid: "ref-1", title: "Listener survey", url: "https://example.org/s" }],
  };

  it("right after a blockquote and at the end of the post, as plain text, cites numbered", async () => {
    installFetch(page([section("Intro"), quote, small, citations, end]));
    const { html } = await renderPage("http://api", "samples", req());
    // ST-10's place: outside the quote's <figure>, immediately after it.
    expect(html).toMatch(/<\/figure><p class="tlr-smallprint">One listener&#39;s experience, not a claim. <sup class="tlr-cite-ref" id="cite-ref-ref-1"><a href="#cite-ref-1">\[1\]<\/a><\/sup><\/p>/);
    // The end of the post, after the citations; the marker is a tool's, never in the page.
    expect(html).toContain('<p class="tlr-smallprint">Not intended to diagnose, treat, or cure any disease.</p>');
    expect(html).not.toContain("podcast-disclaimer");
    expect(html).not.toContain("claim-note");
  });
});
