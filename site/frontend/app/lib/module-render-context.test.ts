// ADR-0046 §4 — the module render-context trust boundary (ECOM-E2, AC-E2.13).
//
// The whole security argument for the `pageBody` seam is that `ctx.html` escapes every
// interpolation with the SAME primitive `renderSection` uses. These tests pin both halves:
// the escaping behaviour, and the shared-primitive identity (if the two ever drifted, the
// trust boundary would drift — ADR-0046 Risks/follow-ups).

import { describe, expect, it } from "vitest";

import { escapeHtml } from "./html-escape";
import { htmlTag, moduleRenderContext, rawHtml } from "./module-render-context";

describe("ADR-0046 ctx.html — the auto-escaping tagged template", () => {
  it("escapes a <script>-bearing interpolation so it renders INERT (AC-E2.13)", () => {
    const hostile = `<script>alert('xss')</script>`;
    const out = htmlTag`<p>${hostile}</p>`;
    expect(out).not.toContain("<script>");
    expect(out).toBe("<p>&lt;script&gt;alert(&#39;xss&#39;)&lt;/script&gt;</p>");
  });

  it("escapes quotes so a value cannot break out of an attribute boundary", () => {
    const hostile = `x" onerror="alert(1)`;
    const out = htmlTag`<img alt="${hostile}">`;
    // Exactly one attribute boundary survives: the injected quote is an entity.
    expect(out).toBe(`<img alt="x&quot; onerror=&quot;alert(1)">`);
  });

  it("uses the SAME escape primitive as renderSection (one escaper, no drift)", () => {
    const corpus = `&<>"'` + `</script><img src=x onerror=1>`;
    expect(htmlTag`${corpus}`).toBe(escapeHtml(corpus));
  });

  it("leaves the static template markup untouched (a module's own markup is trusted)", () => {
    expect(htmlTag`<table><tbody><tr><th scope="row">GTIN</th></tr></tbody></table>`).toBe(
      `<table><tbody><tr><th scope="row">GTIN</th></tr></tbody></table>`,
    );
  });

  it("interpolates null/undefined as empty, never the string 'null' (PQ-5)", () => {
    expect(htmlTag`<p>${null}${undefined}</p>`).toBe("<p></p>");
  });

  it("stringifies and escapes non-strings (numbers, booleans)", () => {
    expect(htmlTag`<span>${1999}</span>`).toBe("<span>1999</span>");
  });

  it("escapes EVERY member of an interpolated array (a list of values is untrusted)", () => {
    expect(htmlTag`${["<b>", "&"]}`).toBe("&lt;b&gt;&amp;");
  });

  it("inserts a raw() value verbatim — the one trusted, core-produced insert", () => {
    const coreRendered = `<section class="tlr-section"><h2>Core</h2></section>`;
    expect(htmlTag`<div>${rawHtml(coreRendered)}</div>`).toBe(`<div>${coreRendered}</div>`);
  });

  it("does not treat a plain object as raw — a module cannot fake the brand", () => {
    // Only rawHtml() produces `{ __tlrRaw: string }`; anything else stringifies + escapes.
    const out = htmlTag`${{ notRaw: "<script>" } as unknown}`;
    expect(out).not.toContain("<script>");
  });
});

describe("ADR-0046 moduleRenderContext", () => {
  const apiFetch = async () => new Response("{}", { status: 200 });
  const base = {
    siteName: "Stub Studio",
    siteDomain: "stub.example",
    apiUrl: "http://api",
    apiFetch,
    // ECOM-FRESH-M2e — null is the unconfigured state, and it is deliberately the
    // FIXTURE default: a consumer must handle "no zone" rather than assume one.
    siteTimezone: null,
    siteIconMark: null,
    pageReviews: [],
  };

  it("carries site identity through and exposes renderedBlocks + html + raw", () => {
    const ctx = moduleRenderContext(base, "<section>blocks</section>");
    expect(ctx.siteName).toBe("Stub Studio");
    expect(ctx.siteDomain).toBe("stub.example");
    expect(ctx.apiUrl).toBe("http://api");
    expect(ctx.apiFetch).toBe(apiFetch);
    expect(ctx.renderedBlocks).toBe("<section>blocks</section>");
    expect(ctx.html`<p>${"<b>"}</p>`).toBe("<p>&lt;b&gt;</p>");
    expect(ctx.html`${ctx.raw(ctx.renderedBlocks)}`).toBe("<section>blocks</section>");
  });

  // v1.1.6 cold review m-3: the page-head marker is the module's, never the author's. A Code
  // block emits the author's HTML raw, so a pasted `<!--tlr:page-head-->` used to reach the
  // module's body and move the title into it (headInBody). Core strips it from all three views.
  it("strips the page-head marker from the authored body before a module sees it (m-3)", () => {
    const authored = `<section>before</section><pre><!--tlr:page-head--></pre><!--tlr:page-head-->`;
    const ctx = moduleRenderContext(base, authored, () => "", authored, authored);
    for (const html of [ctx.renderedBlocks, ctx.leadBlockHtml, ctx.bodyWithoutLeadHtml]) {
      expect(html).not.toContain("<!--tlr:page-head-->");
      expect(html).toBe("<section>before</section><pre></pre>");
    }
  });

  // AC-E2.03 — the gallery half of the seam. Core renders; the module only places.
  describe("ctx.renderGallery (AC-E2.03)", () => {
    const resolver = (name: string) =>
      name === "product-photos" ? `<section class="tlr-gallery">…</section>` : "";

    it("returns core's markup ALREADY MARKED RAW, so the module never calls ctx.raw", () => {
      const ctx = moduleRenderContext(base, "", resolver);
      const g = ctx.renderGallery("product-photos");
      expect(g).not.toBeNull();
      // Placing it through ctx.html inserts core's markup verbatim — no double-escape.
      expect(ctx.html`<div>${g}</div>`).toBe(
        `<div><section class="tlr-gallery">…</section></div>`,
      );
    });

    it("returns null for an unknown binding (honest-empty — the module skips its slot)", () => {
      const ctx = moduleRenderContext(base, "", resolver);
      expect(ctx.renderGallery("nope")).toBeNull();
      // A null interpolates as "", so a skipped slot leaves no chrome behind.
      expect(ctx.html`<div>${ctx.renderGallery("nope")}</div>`).toBe("<div></div>");
    });

    it("returns null when core's emitter rendered nothing (an item-less binding)", () => {
      const ctx = moduleRenderContext(base, "", () => "");
      expect(ctx.renderGallery("empty-one")).toBeNull();
    });

    it("defaults to no galleries when core supplies no resolver (a page with none)", () => {
      const ctx = moduleRenderContext(base, "");
      expect(ctx.renderGallery("anything")).toBeNull();
    });
  });
});
