import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, it, expect } from "vitest";

import { renderGallery, expandGalleries, renderInlineImage } from "./gallery-render";
import type { components } from "./api/types.gen";

type GalleryBinding = components["schemas"]["GalleryBinding"];

const item = (over: Partial<NonNullable<GalleryBinding["items"]>[number]> = {}) => ({
  media_id: "m-1",
  alt: "a person at a booth",
  caption: null,
  keywords: null,
  href: null,
  credit: null,
  ...over,
});

const gallery = (over: Partial<GalleryBinding> = {}): GalleryBinding => ({
  name: "event-recap",
  title: null,
  layout: "slide",
  lightbox: true,
  items: [item()],
  ...over,
});

describe("renderGallery", () => {
  it("renders semantic figure/figcaption with the caption as real DOM text (AC-1/AC-3)", () => {
    const html = renderGallery(gallery({ items: [item({ caption: "At the booth" })] }));
    expect(html).toContain('<figure class="tlr-gallery-figure">');
    expect(html).toContain('<figcaption class="tlr-gallery-caption">At the booth</figcaption>');
  });

  it("serves responsive variants (srcset/sizes) with the full original kept for the lightbox (AC-5)", () => {
    const html = renderGallery(
      gallery({ items: [item({ alt: "Heather on a panel", caption: "On the panel" })] }),
    );
    // BACKLOG-0509: the default is the server's 4x3 crop, as every other aspect is its own (0499).
    expect(html).toContain('src="/api/media/m-1?w=400&amp;ar=4x3"');
    expect(html).toContain('srcset="/api/media/m-1?w=400&amp;ar=4x3 400w, /api/media/m-1?w=900&amp;ar=4x3 900w"');
    expect(html).toContain('sizes=');
    // The bare original (no ?w) is carried for full-size zoom — never upscaled.
    expect(html).toContain('data-zoom-src="/api/media/m-1"');
    expect(html).toContain('alt="Heather on a panel"');
  });

  it("an uncropped gallery (the product fold, v1.1.6 B-1) serves the whole photo: no ar=, no data-aspect", () => {
    // John, 2026-11-24: "Product stays uncropped". Even a stored aspect asks for no crop here.
    const html = renderGallery(gallery({ aspect: "4:5" }), {}, { uncropped: true });
    expect(html).not.toContain("ar=");
    expect(html).not.toContain("data-aspect");
    expect(html).toContain('src="/api/media/m-1?w=400"');
    expect(html).toContain(
      'srcset="/api/media/m-1?w=300 300w, /api/media/m-1?w=400 400w, /api/media/m-1?w=600 600w, /api/media/m-1?w=900 900w"',
    );
    expect(html).toContain('data-zoom-src="/api/media/m-1"');
  });

  it("does NOT render keyword tags on-page (removed; kept in JSON-LD only)", () => {
    const html = renderGallery(gallery({ items: [item({ keywords: ["Summit 2025", "booth"] })] }));
    expect(html).not.toContain("tlr-gallery-keywords");
    expect(html).not.toContain("tlr-gallery-keyword");
    expect(html).not.toContain("/tag/");
  });

  it("escapes author text so a caption cannot inject markup (XSS — Orly)", () => {
    const html = renderGallery(
      gallery({ items: [item({ alt: 'x"><img onerror=alert(1)>', caption: "<script>alert(1)</script>" })] }),
    );
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).not.toContain("<img onerror");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&quot;&gt;&lt;img");
  });

  it("wraps the image in a link when href is present", () => {
    const html = renderGallery(gallery({ items: [item({ href: "/products/x" })] }));
    expect(html).toContain('<a class="tlr-gallery-link" href="/products/x">');
  });

  it("carries layout + lightbox as data attributes (drive CSS + enhancer)", () => {
    expect(renderGallery(gallery({ layout: "grid" }))).toContain('data-layout="grid"');
    expect(renderGallery(gallery({ layout: "slide" }))).toContain('data-layout="slide"');
    expect(renderGallery(gallery({ lightbox: false }))).toContain('data-lightbox="off"');
    expect(renderGallery(gallery({ lightbox: true }))).toContain('data-lightbox="on"');
  });

  it("renders nothing for an empty gallery (no empty chrome — PQ-5)", () => {
    expect(renderGallery(gallery({ items: [] }))).toBe("");
  });

  // 2026-07-30 — the gallery rides the ONE slider rail instead of its own injected controls.
  describe("slide mode rides the shared slider rail", () => {
    it("renders the rail's arrows SERVER-SIDE, born hidden", () => {
      const html = renderGallery(gallery({ layout: "slide" }));
      expect(html).toContain('<div class="tlr-slider">');
      expect(html).toContain('class="tlr-slider-arrow tlr-slider-arrow--prev is-hidden"');
      expect(html).toContain('class="tlr-slider-arrow tlr-slider-arrow--next is-hidden"');
    });

    it("makes the gallery's own <ul> the track, so the items stay list items", () => {
      const html = renderGallery(gallery({ layout: "slide" }));
      // The class slider-enhance binds to, ON the <ul> — not on a <div> wrapped around it
      // (a wrapper would strip the <li>s of their listitem role: axe 1.3.1, GALLERY-01 D-2).
      expect(html).toContain('<ul class="tlr-gallery-grid tlr-slider-track">');
      expect(html).toContain('<li class="tlr-gallery-item">');
    });

    it("carries NO second button pattern — the old .tlr-gallery-nav is gone", () => {
      const html = renderGallery(gallery({ layout: "slide" }));
      expect(html).not.toContain("tlr-gallery-nav");
      expect(html).not.toContain("tlr-gallery-controls");
    });

    it("gives GRID mode no rail — a wall of images does not scroll (PQ-5)", () => {
      const html = renderGallery(gallery({ layout: "grid" }));
      expect(html).not.toContain("tlr-slider");
      expect(html).toContain('<ul class="tlr-gallery-grid">');
    });

    // REVERSED 2026-09-10 (John). This used to assert "gives LOGOS the rail too". It no
    // longer does, and the assertion is inverted rather than deleted: the rail is exactly
    // what a logo strip must NOT get, because `scrollByCard` advances by one card and a logo
    // card is narrow, so every click moved the strip a token distance. Logos are a marquee
    // now (see renderGallery). Keeping the negative assertion means a future change that
    // quietly re-attaches the rail fails here instead of shipping the unrewarding click back.
    it("does NOT give LOGOS the arrow rail — it is a marquee, not a click-carousel", () => {
      const html = renderGallery(gallery({ layout: "logos" }));
      expect(html).not.toContain('<div class="tlr-slider">');
      expect(html).not.toContain("tlr-slider-track");
      expect(html).not.toContain("tlr-slider-arrow");
    });
  });

  // GALLERY-04 — the logo marquee (John, 2026-09-10).
  describe("logos marquee", () => {
    it("emits the strip twice so a -50% translate loops with no visible seam", () => {
      const html = renderGallery(
        gallery({ layout: "logos", items: [item({ media_id: "logo-1", alt: "Acme Co" })] }),
      );
      const copies = html.match(/<ul class="tlr-gallery-grid"/g) ?? [];
      expect(copies).toHaveLength(2);
      // The second copy is decorative — a reader hears each logo once, not twice.
      expect(html).toContain('<ul class="tlr-gallery-grid" aria-hidden="true">');
    });

    it("makes the strip itself a focusable pause control (WCAG 2.2.2, keyboard-reachable)", () => {
      const html = renderGallery(gallery({ layout: "logos" }));
      expect(html).toContain('class="tlr-logo-marquee"');
      expect(html).toContain('tabindex="0"');
      expect(html).toContain('role="button"');
      expect(html).toContain('aria-pressed="false"');
      // An accessible name, because a control that announces only "button" is not usable.
      expect(html).toMatch(/aria-label="Logo strip[^"]*pause[^"]*"/);
    });

    // ── The lazy-loading defect (John, 2026-09-11) ──────────────────────────
    //
    // "after first round of images scroll by we hit a long white space where no logos
    // appear at all". Measured cause: `@keyframes tlr-logo-marquee` animates `translate`,
    // which does not move LAYOUT position — the position `loading="lazy"` is judged
    // against. A logo that starts outside the viewport therefore stays outside it forever:
    // on a 22-logo strip, 7 of 44 images loaded and the other 37 were never requested at
    // all. These tests pin the two halves of the fix so the whole strip cannot silently go
    // back to being lazy.
    const strip = (n: number) =>
      renderGallery(
        gallery({
          layout: "logos",
          items: Array.from({ length: n }, (_, i) =>
            item({ media_id: `logo-${i}`, alt: `Logo ${i}` }),
          ),
        }),
      );
    const copies = (html: string) =>
      html.split('<ul class="tlr-gallery-grid"').slice(1);

    it("fetches the first six logos of the VISIBLE copy at first paint", () => {
      const [real] = copies(strip(22));
      expect((real.match(/loading="eager"/g) ?? [])).toHaveLength(6);
      // ...and the rest of that copy waits, marked for the enhancer to promote.
      expect((real.match(/data-marquee-deferred/g) ?? [])).toHaveLength(16);
    });

    it("fetches NONE of the clone at first paint — 22 logos must not be 44 requests", () => {
      const [, clone] = copies(strip(22));
      expect(clone).not.toContain('loading="eager"');
      expect((clone.match(/data-marquee-deferred/g) ?? [])).toHaveLength(22);
      // The clone is off-screen at first paint by a whole copy's width, so an eager logo
      // there is a request for something nobody can see. Its images carry byte-identical
      // src/srcset, so when the enhancer promotes them they come from cache.
    });

    it("never marks a logo both eager and deferred", () => {
      const html = strip(22);
      const imgs = html.match(/<img class="tlr-gallery-logo-image"[^>]*>/g) ?? [];
      expect(imgs).toHaveLength(44);
      for (const img of imgs) {
        const eager = img.includes('loading="eager"');
        const deferred = img.includes("data-marquee-deferred");
        expect(eager).not.toBe(deferred);
      }
      expect(imgs.filter((i) => i.includes('loading="eager"'))).toHaveLength(6);
    });

    it("a strip SHORTER than the eager count is entirely eager in the visible copy", () => {
      const [real, clone] = copies(strip(3));
      expect((real.match(/loading="eager"/g) ?? [])).toHaveLength(3);
      expect(real).not.toContain("data-marquee-deferred");
      // The clone still defers: three logos or thirty, nothing off-screen is fetched early.
      expect((clone.match(/data-marquee-deferred/g) ?? [])).toHaveLength(3);
    });

    it("deferred logos carry fetchpriority=low so they never outrank real content", () => {
      const [real] = copies(strip(22));
      const deferred = (real.match(/<img[^>]*data-marquee-deferred[^>]*>/g) ?? []);
      expect(deferred).toHaveLength(16);
      for (const img of deferred) expect(img).toContain('fetchpriority="low"');
    });
  });

  // GALLERY-03 — the read-only logo-wall carousel (John, 2026-08-17).
  describe("logos layout", () => {
    it("carries data-layout=logos and forces data-lightbox=off regardless of the stored value", () => {
      expect(renderGallery(gallery({ layout: "logos", lightbox: true }))).toContain(
        'data-layout="logos" data-lightbox="off"',
      );
      expect(renderGallery(gallery({ layout: "logos", lightbox: false }))).toContain(
        'data-layout="logos" data-lightbox="off"',
      );
    });

    it("renders a height-capped, width-auto image — no ?w=, uses ?h= at 1x/2x/3x", () => {
      const html = renderGallery(
        gallery({ layout: "logos", items: [item({ media_id: "logo-1", alt: "Acme Co" })] }),
      );
      expect(html).toContain('<img class="tlr-gallery-logo-image"');
      expect(html).toContain('src="/api/media/logo-1?h=50"');
      expect(html).toContain(
        'srcset="/api/media/logo-1?h=50 1x, /api/media/logo-1?h=100 2x, /api/media/logo-1?h=150 3x"',
      );
      expect(html).toContain('alt="Acme Co"');
      expect(html).not.toMatch(/[?&]w=/);
    });

    // MEDIA-DIM (BACKLOG-0111). The reserved box is the whole point: without the
    // attribute pair the browser gives a logo ZERO width until its bytes land, which is
    // the reflow this exists to remove (measured on the real wall: 0/22 reserved before,
    // 22/22 after).
    it("emits the INTRINSIC width/height when the dimensions map has the id", () => {
      const html = renderGallery(
        gallery({ layout: "logos", items: [item({ media_id: "logo-1", alt: "Acme Co" })] }),
        { "logo-1": { width: 1207, height: 300 } },
      );
      // The source pair, not the rendition's (483x120) — the exact ratio, no rounding
      // drift, and it does not have to change when the ladder does.
      expect(html).toContain('width="1207" height="300"');
    });

    it("emits NO width/height when the id is absent from the map", () => {
      const html = renderGallery(
        gallery({ layout: "logos", items: [item({ media_id: "logo-1", alt: "Acme Co" })] }),
        { "someone-else": { width: 100, height: 100 } },
      );
      // Absent means unknown, and unknown must render exactly as it did before rather
      // than guess a ratio — a wrong one visibly squashes a wordmark on first paint.
      expect(html).not.toMatch(/\swidth="/);
      expect(html).not.toMatch(/\sheight="/);
    });

    it("offers only the rungs the source is actually tall enough for", () => {
      // 78px tall — this is Rockstar Blends, a real logo on johnhiemstra.com. Against the
      // old 120 rung it was never resized at all (`resize_to_height` never upscales), so
      // the route served its raw 26,643 B PNG as the 1x image. Asking only for 50 gets a
      // real 5,364 B rendition.
      const html = renderGallery(
        gallery({ layout: "logos", items: [item({ media_id: "logo-1", alt: "Acme Co" })] }),
        { "logo-1": { width: 332, height: 78 } },
      );
      expect(html).toContain('srcset="/api/media/logo-1?h=50 1x"');
      expect(html).not.toContain("h=100");
      expect(html).not.toContain("h=150");
    });

    it("keeps the base rung when the source is shorter than even 1x", () => {
      // Nothing to offer, but the img still needs a src — the route serves the original
      // rather than upscaling, which is the pre-existing behaviour and stays correct.
      const html = renderGallery(
        gallery({ layout: "logos", items: [item({ media_id: "logo-1", alt: "Acme Co" })] }),
        { "logo-1": { width: 200, height: 40 } },
      );
      expect(html).toContain('src="/api/media/logo-1?h=50"');
      expect(html).toContain('srcset="/api/media/logo-1?h=50 1x"');
    });

    it("never wraps the image in a link, even when href is set on the item", () => {
      const html = renderGallery(
        gallery({ layout: "logos", items: [item({ href: "/partners/acme" })] }),
      );
      expect(html).not.toContain("tlr-gallery-link");
      expect(html).not.toContain("<a ");
    });

    it("never renders a caption or credit, even when set on the item", () => {
      const html = renderGallery(
        gallery({
          layout: "logos",
          items: [item({ caption: "Acme Co", credit: "Photo: Acme" })],
        }),
      );
      expect(html).not.toContain("tlr-gallery-caption");
      expect(html).not.toContain("tlr-gallery-credit");
      expect(html).not.toContain("<figcaption");
    });

    it("has no data-zoom-src — nothing to zoom into with lightbox always off", () => {
      const html = renderGallery(gallery({ layout: "logos" }));
      expect(html).not.toContain("data-zoom-src");
    });

    // REPLACED 2026-09-10. The `--logo` modifier is gone: its only rule was
    // `scroll-snap-align: start`, for a scroller the marquee replaced, and `guard:markup`
    // (GUARD-01) fails any tlr-* class that paints nothing. Asserting its ABSENCE keeps the
    // guard's finding from being quietly undone by a future edit that re-adds the class
    // without a rule.
    it("does not mark items with a --logo modifier — it painted nothing once the marquee landed", () => {
      const html = renderGallery(gallery({ layout: "logos" }));
      expect(html).toContain('<li class="tlr-gallery-item">');
      expect(html).not.toContain("tlr-gallery-item--logo");
    });
  });

  // BACKLOG-0318 — ARIA does not allow role="button" on <figure> (axe aria-allowed-role,
  // Lighthouse 0.99). The trigger is a real <button>, rendered here, never injected.
  describe("lightbox trigger (BACKLOG-0318)", () => {
    const figures = (html: string) =>
      Array.from(html.matchAll(/<figure\b([^>]*)>([\s\S]*?)<\/figure>/g)).map((m) => ({
        attrs: m[1],
        inner: m[2],
      }));
    const triggerLabel = (inner: string) =>
      /<button type="button" class="tlr-gallery-zoom-trigger" aria-haspopup="dialog" aria-label="([^"]*)">/.exec(
        inner,
      )?.[1];

    for (const layout of ["slide", "grid"] as const) {
      it(`${layout}: an unlinked item's image sits in a <button> inside a role-less <figure>`, () => {
        const html = renderGallery(gallery({ layout, lightbox: true }));
        const [fig] = figures(html);
        expect(fig, "no figure rendered").toBeDefined();
        expect(fig.attrs).toBe(' class="tlr-gallery-figure"');
        expect(fig.attrs).not.toContain("role=");
        expect(fig.inner).toMatch(
          /^<button type="button" class="tlr-gallery-zoom-trigger" aria-haspopup="dialog" aria-label="[^"]+"><img class="tlr-gallery-image" [^>]*\/><\/button>$/,
        );
      });
    }

    it("keeps the caption a figcaption of the figure, outside the button", () => {
      const html = renderGallery(gallery({ items: [item({ caption: "At the booth" })] }));
      const [fig] = figures(html);
      expect(fig.inner).toMatch(
        /<\/button><figcaption class="tlr-gallery-caption">At the booth<\/figcaption>$/,
      );
    });

    it("names the button with the visible caption first, then the action (WCAG 2.5.3)", () => {
      const html = renderGallery(
        gallery({ items: [item({ alt: "a person at a booth", caption: "At the booth" })] }),
      );
      const label = triggerLabel(figures(html)[0].inner)!;
      expect(label.startsWith("At the booth")).toBe(true);
      expect(label.length).toBeGreaterThan("At the booth".length);
    });

    it("names the button with the alt when there is no caption", () => {
      const html = renderGallery(gallery({ items: [item({ alt: "a person at a booth" })] }));
      const label = triggerLabel(figures(html)[0].inner)!;
      expect(label.startsWith("a person at a booth")).toBe(true);
      expect(label.length).toBeGreaterThan("a person at a booth".length);
    });

    it("escapes author text inside the button's name", () => {
      const html = renderGallery(gallery({ items: [item({ caption: 'Q"><b>x</b>' })] }));
      const label = triggerLabel(figures(html)[0].inner)!;
      expect(label).toContain("Q&quot;&gt;&lt;b&gt;x&lt;/b&gt;");
    });

    it("leaves a linked item as the link it was — no button", () => {
      const html = renderGallery(gallery({ items: [item({ href: "/products/x" })] }));
      expect(html).toContain(
        '<figure class="tlr-gallery-figure"><a class="tlr-gallery-link" href="/products/x"><img ',
      );
      expect(html).not.toContain("tlr-gallery-zoom-trigger");
    });

    it("renders no button with the lightbox off", () => {
      for (const layout of ["slide", "grid"] as const) {
        const html = renderGallery(gallery({ layout, lightbox: false }));
        expect(html).not.toContain("tlr-gallery-zoom-trigger");
        expect(figures(html)[0].inner).toMatch(/^<img class="tlr-gallery-image" /);
      }
    });

    it("renders no button for logos, whatever the stored lightbox value", () => {
      const html = renderGallery(gallery({ layout: "logos", lightbox: true }));
      expect(html).not.toContain("tlr-gallery-zoom-trigger");
      expect(html).not.toContain("<figure");
    });

    it("gives every unlinked item its own trigger in a mixed gallery", () => {
      const html = renderGallery(
        gallery({
          layout: "grid",
          items: [
            item({ media_id: "m-1", caption: "One" }),
            item({ media_id: "m-2", href: "/x" }),
            item({ media_id: "m-3", alt: "three" }),
          ],
        }),
      );
      const figs = figures(html);
      expect(figs).toHaveLength(3);
      expect(triggerLabel(figs[0].inner)?.startsWith("One")).toBe(true);
      expect(triggerLabel(figs[1].inner)).toBeUndefined();
      expect(triggerLabel(figs[2].inner)?.startsWith("three")).toBe(true);
    });
  });
});

describe("renderInlineImage (BLOCKS-05 — full-width Image block, Variant A)", () => {
  // AC-3 — the optional visible caption as REAL DOM <figcaption> text.
  it("renders the caption as a real <figcaption> text node, never pixels (AC-3)", () => {
    const html = renderInlineImage("m-1", "a florist at the bench", "Spring window", "Dahlias, just in");
    // The figure + the caption element with the escaped caption text.
    expect(html).toContain('<figure class="tlr-image-figure">');
    expect(html).toContain('<figcaption class="tlr-image-caption">Dahlias, just in</figcaption>');
    // The caption appears ONLY as figcaption text — never baked into a background-image
    // / url(...) / the img src/srcset (the gallery discipline, ADR-0021).
    expect(html).not.toMatch(/background-image|url\(/);
    expect(html).not.toMatch(/src="[^"]*Dahlias/);
    expect(html).not.toMatch(/srcset="[^"]*Dahlias/);
    // The optional title renders as an escaped <h2> above the figure (no heading skip).
    expect(html).toContain('<h2 class="tlr-image-title">Spring window</h2>');
  });

  it("reads in order: caption sits AFTER the <img> inside the <figure> (AC-3/AC-9)", () => {
    const html = renderInlineImage("m-1", "alt text", null, "the caption");
    const imgPos = html.indexOf("<img");
    const capPos = html.indexOf("<figcaption");
    expect(imgPos).toBeGreaterThan(-1);
    expect(capPos).toBeGreaterThan(imgPos); // caption is after the image (reading order)
  });

  it("omits the <figcaption> entirely when there is no caption (PQ-5 honesty — AC-3)", () => {
    const html = renderInlineImage("m-1", "alt only");
    expect(html).toContain('<figure class="tlr-image-figure">');
    expect(html).not.toContain("tlr-image-caption"); // no empty caption claiming content
    expect(html).toContain('alt="alt only"');
  });

  it("returns '' for a missing media_id (honest empty, never chrome)", () => {
    expect(renderInlineImage("", "alt")).toBe("");
  });

  // BLOCKS-05 — the uniform 3:2 body-image crop: every inline Image block requests a
  // SERVER-cropped rendition (?w&ar=3x2) at the two allowlisted crop widths, so the
  // browser downloads a small already-cropped image (not the full-aspect original).
  it("serves a server-cropped 3:2 rendition (?w&ar=3x2) at the crop widths, never a bare-original src", () => {
    const html = renderInlineImage("m-2", "a wide landscape");
    // The default src is a CROPPED rendition (small width + ar=3x2), never a bare ?w= or
    // the bare original.
    expect(html).toContain('src="/api/media/m-2?w=400&amp;ar=3x2"');
    // The srcset carries BOTH crop widths, each an ?w&ar=3x2 crop (no bare-original
    // candidate anymore — the crop is the whole point).
    expect(html).toContain("/api/media/m-2?w=400&amp;ar=3x2 400w");
    expect(html).toContain("/api/media/m-2?w=900&amp;ar=3x2 900w");
    // Center-crop: ImageBlock carries no focal, so no fx/fy is ever sent (an unset focal
    // must stay unset — it would fragment the server-side crop cache; media-url.ts).
    expect(html).not.toMatch(/[?&]fx=/);
    expect(html).not.toMatch(/[?&]fy=/);
    // No bare-original DEFAULT src (the src= is a crop; the bare original is only the
    // data-zoom-src lightbox source).
    expect(html).not.toMatch(/\ssrc="\/api\/media\/m-2"/);
    expect(html).toContain('data-zoom-src="/api/media/m-2"');
    // sizes reflects the body slot band.
    expect(html).toContain("sizes=");
  });

  // AC-3-XSS (Orly) — title/caption are the two NEW visible author fields; they go
  // through the shared escapeHtml. A hostile corpus renders inert escaped text.
  it("escapes a hostile caption/title so no live markup survives (AC-3-XSS — Orly)", () => {
    const html = renderInlineImage(
      "m-1",
      'x"><img onerror=alert(1)>',
      "<script>alert('t')</script>",
      '"></figcaption><script>alert(1)</script>',
    );
    // No LIVE script tag and no LIVE event-handler-bearing tag: the angle brackets
    // are escaped, so `<script`/`<img onerror` can only appear as inert escaped text,
    // never as a real element. (We assert the dangerous OPENING-BRACKET form is gone —
    // `onerror=` as inert text inside an escaped attribute value is harmless.)
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/<img onerror/i);
    expect(html).toContain("&lt;script&gt;"); // the script tag is inert text
    expect(html).toContain("&quot;"); // a quote can't break out of an attribute
  });
});

describe("renderInlineImage — fit (BACKLOG-0201: a body image may be the shape it is)", () => {
  // A 3:4 portrait — the RSB case: cropped to 3:2 it keeps half its height.
  const DIMS = { "m-9": { width: 1941, height: 2587 } };

  it("AC-1: no fit, null fit and 'cover' all render today's uniform 3:2 crop, unchanged", () => {
    const legacy = renderInlineImage("m-9", "a portrait", null, null);
    // A block stored before 0201 carries no `fit` at all — it must render byte-identically
    // to an explicit cover, which is what "no existing site changes shape" means.
    expect(renderInlineImage("m-9", "a portrait", null, null, null, DIMS)).toBe(legacy);
    expect(renderInlineImage("m-9", "a portrait", null, null, "cover", DIMS)).toBe(legacy);
    expect(legacy).toContain('src="/api/media/m-9?w=400&amp;ar=3x2"');
    expect(legacy).toContain('width="900" height="600"');
    expect(legacy).toContain('<img class="tlr-image-img" ');
    expect(legacy).not.toContain("--contain");
    // A cover block ignores the dimension map: its box is the crop's, not the original's.
    expect(legacy).not.toContain("1941");
  });

  it("AC-2: 'contain' asks for the SAME widths with NO ar, and stamps the TRUE intrinsic pair", () => {
    const html = renderInlineImage("m-9", "a portrait", null, null, "contain", DIMS);
    expect(html).toContain('src="/api/media/m-9?w=400"');
    expect(html).toContain("/api/media/m-9?w=400 400w");
    expect(html).toContain("/api/media/m-9?w=900 900w");
    expect(html).not.toMatch(/ar=/); // no crop requested anywhere in the markup
    expect(html).toContain('width="1941" height="2587"');
    expect(html).not.toContain('width="900" height="600"'); // never claims 3:2
    expect(html).toContain('class="tlr-image-img tlr-image-img--contain"');
    // The figure carries the same pair for the CSS width rule (the 60vh cap + the caption
    // centred under the image, not the column).
    expect(html).toContain(
      '<figure class="tlr-image-figure tlr-image-figure--contain" style="--tlr-image-w: 1941; --tlr-image-h: 2587">',
    );
  });

  it("AC-2: 'contain' with UNKNOWN dimensions emits no box at all — never a false 3:2", () => {
    const html = renderInlineImage("m-9", "a portrait", null, null, "contain", {});
    expect(html).toContain("tlr-image-img--contain");
    expect(html).not.toMatch(/\swidth="/);
    expect(html).not.toMatch(/\sheight="/);
    expect(html).not.toContain("style=");
    expect(html).toContain('<figure class="tlr-image-figure tlr-image-figure--contain">');
  });

  it("AC-2: a hostile dimension map cannot put markup or a non-positive box into the page (F-4)", () => {
    const hostile = {
      "m-9": { width: '1"><script>alert(1)</script>' as unknown as number, height: -2 },
    };
    const html = renderInlineImage("m-9", "a portrait", null, null, "contain", hostile);
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/\swidth="/);
    expect(html).not.toContain("style=");
  });

  it("AC-4: the lightbox source is the bare original in BOTH fits", () => {
    for (const fit of ["cover", "contain"] as const) {
      const html = renderInlineImage("m-9", "a portrait", null, null, fit, DIMS);
      expect(html).toContain('data-zoom-src="/api/media/m-9"');
    }
  });

  it("caption centering (John, 2026-09-22): the caption sits in the figure after the image, and app.scss centres it", () => {
    for (const fit of ["cover", "contain"] as const) {
      const html = renderInlineImage("m-9", "a portrait", null, "Behind the lens", fit, DIMS);
      // Inside the SAME figure the contain fit sizes to the image — so it wraps at the
      // image's width, not the column's.
      expect(html).toMatch(
        /<figure class="tlr-image-figure[^"]*"[^>]*><img [^>]*\/><figcaption class="tlr-image-caption">Behind the lens<\/figcaption><\/figure>/,
      );
    }
    const scss = readFileSync(join(__dirname, "..", "app.scss"), "utf8");
    const rule = (sel: string) => {
      // The rule may open a selector list (`.tlr-image-caption,\n.tlr-video-caption {`, one
      // caption voice since 2026-10-05), so the selector ends at " {" or at ",\n".
      const solo = scss.indexOf(`\n${sel} {`);
      const at = solo > -1 ? solo : scss.indexOf(`\n${sel},\n`);
      expect(at, `${sel} has a rule in app.scss`).toBeGreaterThan(-1);
      return scss.slice(at, scss.indexOf("\n}", at));
    };
    expect(rule(".tlr-image-caption")).toMatch(/^\s*text-align: center;/m);
    // The figure — not only the image — is what the contain fit sizes, capped at 60vh.
    expect(rule(".tlr-image-figure--contain")).toContain("60vh * var(--tlr-image-w) / var(--tlr-image-h)");
    expect(rule(".tlr-image-img--contain")).toContain("max-height: 60vh");
  });
});

describe("expandGalleries", () => {
  it("replaces a {{gallery.NAME}} placeholder in place", () => {
    const out = expandGalleries("<p>intro</p>{{gallery.event-recap}}<p>end</p>", [gallery()]);
    expect(out).toContain("</p><section class=\"tlr-gallery\"");
    expect(out).not.toContain("{{gallery.event-recap}}");
    expect(out.indexOf("<section")).toBeLessThan(out.indexOf("<p>end</p>"));
  });

  it("auto-appends a gallery that has no placeholder (no-code default)", () => {
    const out = expandGalleries("<p>only intro</p>", [gallery()]);
    expect(out.startsWith("<p>only intro</p>")).toBe(true);
    expect(out).toContain('<section class="tlr-gallery"');
  });

  it("leaves html untouched when a gallery is empty", () => {
    const out = expandGalleries("<p>x</p>", [gallery({ items: [] })]);
    expect(out).toBe("<p>x</p>");
  });
});
