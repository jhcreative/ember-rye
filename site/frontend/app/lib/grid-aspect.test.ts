// BACKLOG-0499 — the aspect option on image grids and on a pillar's child cards.
//
// Done-when, at the emitter: (1) a slide or grid gallery takes `aspect`; (2) a pillar takes it
// for its cards; (3) the image is the SERVER crop of that aspect (`ar=`), never a CSS trim of a
// 4:3 file, and its width/height state the same ratio so the box is reserved before decode;
// (4) a binding or pillar without the option renders byte-for-byte what it did. What a unit
// cannot see (the decoded pixel ratio, layout shift) is grid-aspect.spec.ts's job.

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { components } from "./api/types.gen";
import { renderGallery } from "./gallery-render";
import { composePillarHtml, type ChildLink } from "./pillar-slot";
import { pillarItemListJsonLd } from "./pillar-jsonld";

type GalleryBinding = components["schemas"]["GalleryBinding"];

const MID = "3cdd055a-1400-4574-91ba-38fcae0b1d5e";

const gallery = (over: Partial<GalleryBinding> = {}): GalleryBinding => ({
  name: "rings",
  title: null,
  layout: "grid",
  lightbox: true,
  items: [{ media_id: MID, alt: "A silver ring on slate", caption: null }],
  ...over,
});

const child = (over: Partial<ChildLink> = {}): ChildLink => ({
  slug: "life-chain",
  title: "Life Chain",
  cardMediaId: MID,
  cardFocalX: null,
  cardFocalY: null,
  summary: null,
  status: "published",
  ...over,
});

const imgTag = (html: string, cls: string) => {
  const m = new RegExp(`<img class="${cls}"[^>]*>`).exec(html);
  if (!m) throw new Error(`no <img class="${cls}"> in ${html}`);
  return m[0];
};

const CASES = [
  { aspect: "4:5", token: "4x5", w: 400, h: 500 },
  { aspect: "1:1", token: "1x1", w: 400, h: 400 },
  { aspect: "16:9", token: "16x9", w: 400, h: 225 },
] as const;

describe("0499 · a gallery's aspect", () => {
  // 0499's done-when 4 held the default on the old markup. BACKLOG-0509 (John, 2026-11-23: "Fix it
  // in v1.1.6") moves the default onto the same path as every other aspect: the server's 4x3 crop.
  it("4: a binding without aspect renders exactly what an explicit 4:3 does: the 4x3 crop, 400x300", () => {
    for (const layout of ["grid", "slide"] as const) {
      const before = renderGallery(gallery({ layout }));
      expect(renderGallery(gallery({ layout, aspect: "4:3" }))).toBe(before);
      expect(before).not.toContain("data-aspect");
      const img = imgTag(before, "tlr-gallery-image");
      expect(img).toContain(`src="/api/media/${MID}?w=400&amp;ar=4x3"`);
      expect(img).toContain(`?w=900&amp;ar=4x3 900w`);
      expect(img).toContain('width="400" height="300"');
    }
  });

  it("0509: the default box follows its ratio, not the 300px height hint", () => {
    const scss = readFileSync(join(__dirname, "..", "app.scss"), "utf8");
    expect(scss).toMatch(/\n\.tlr-gallery-image \{[^}]*height: auto;[^}]*aspect-ratio: 4 \/ 3/);
  });

  for (const c of CASES) {
    it(`1, 3: a ${c.aspect} grid and slide ask the server for the ${c.token} crop and reserve ${c.w}x${c.h}`, () => {
      for (const layout of ["grid", "slide"] as const) {
        const html = renderGallery(gallery({ layout, aspect: c.aspect }));
        expect(html).toContain(`data-aspect="${c.token}"`);
        const img = imgTag(html, "tlr-gallery-image");
        expect(img).toContain(
          `src="/api/media/${MID}?w=400&amp;ar=${c.token}"`,
        );
        expect(img).toContain(`?w=900&amp;ar=${c.token} 900w`);
        expect(img).toContain(`width="${c.w}" height="${c.h}"`);
        // The lightbox still opens the whole picture, whatever the grid crops.
        expect(img).toContain(`data-zoom-src="/api/media/${MID}"`);
      }
    });
  }

  it("a logo strip has no box, so it ignores the aspect", () => {
    const html = renderGallery(gallery({ layout: "logos", aspect: "16:9" }));
    expect(html).toBe(renderGallery(gallery({ layout: "logos" })));
    expect(html).not.toContain("data-aspect");
  });
});

describe("0499 · a pillar's card aspect", () => {
  it("4: no aspect, null and 4:3 all render today's 4:3 cards", () => {
    const before = composePillarHtml("", "films", [child()]);
    expect(composePillarHtml("", "films", [child()], null)).toBe(before);
    expect(composePillarHtml("", "films", [child()], "4:3")).toBe(before);
    expect(before).not.toContain("data-aspect");
    expect(imgTag(before, "tlr-page-card-img")).toContain(
      'width="400" height="300"',
    );
  });

  for (const c of CASES) {
    it(`2, 3: ${c.aspect} cards use the ${c.token} crop and reserve ${c.w}x${c.h}`, () => {
      const html = composePillarHtml("", "films", [child()], c.aspect);
      expect(html).toContain(
        `<ul class="tlr-page-card-grid" data-aspect="${c.token}">`,
      );
      const img = imgTag(html, "tlr-page-card-img");
      expect(img).toContain(`?w=400&amp;ar=${c.token}"`);
      expect(img).toContain(`?w=900&amp;ar=${c.token} 900w`);
      expect(img).toContain(`width="${c.w}" height="${c.h}"`);
    });
  }

  it("the ItemList names the image the card shows", () => {
    const ld = pillarItemListJsonLd(
      "films",
      [child()],
      null,
      undefined,
      "16:9",
    );
    expect(ld).toContain(`ar=16x9`);
    expect(pillarItemListJsonLd("films", [child()], null)).toContain("ar=4x3");
  });
});

describe("0499 · the boxes in app.scss match the crops", () => {
  const scss = readFileSync(join(__dirname, "..", "app.scss"), "utf8");
  for (const c of CASES) {
    const [w, h] = c.aspect.split(":");
    it(`${c.aspect}: the gallery image and the card media both take ${w} / ${h}`, () => {
      expect(scss).toMatch(
        new RegExp(
          `\\.tlr-gallery\\[data-aspect="${c.token}"\\] \\.tlr-gallery-image[^{]*\\{[^}]*aspect-ratio: ${w} / ${h}`,
        ),
      );
      expect(scss).toMatch(
        new RegExp(
          `\\.tlr-page-card-grid\\[data-aspect="${c.token}"\\] \\.tlr-page-card-media[^{]*\\{[^}]*aspect-ratio: ${w} / ${h}`,
        ),
      );
    });
  }
});
