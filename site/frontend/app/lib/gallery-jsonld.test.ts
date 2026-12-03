import { describe, it, expect } from "vitest";

import { imageGalleryJsonLd } from "./gallery-jsonld";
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
  title: "Summit 2025",
  layout: "slide",
  lightbox: true,
  items: [item()],
  ...over,
});

describe("imageGalleryJsonLd", () => {
  it("emits a valid ImageGallery with one ImageObject per item (AC-7)", () => {
    const doc = JSON.parse(imageGalleryJsonLd(gallery())!);
    expect(doc["@type"]).toBe("ImageGallery");
    expect(doc.name).toBe("Summit 2025");
    expect(doc.associatedMedia).toHaveLength(1);
    expect(doc.associatedMedia[0]).toMatchObject({
      "@type": "ImageObject",
      name: "a person at a booth",
    });
  });

  it("uses an absolute contentUrl when an origin is given (Rich Results)", () => {
    const doc = JSON.parse(imageGalleryJsonLd(gallery(), "https://site.test")!);
    expect(doc.associatedMedia[0].contentUrl).toBe("https://site.test/api/media/m-1");
  });

  it("falls back to a relative contentUrl with no origin", () => {
    const doc = JSON.parse(imageGalleryJsonLd(gallery())!);
    expect(doc.associatedMedia[0].contentUrl).toBe("/api/media/m-1");
  });

  it("carries caption + keywords (comma-joined) and omits empty fields", () => {
    const doc = JSON.parse(
      imageGalleryJsonLd(gallery({ items: [item({ caption: "On the panel", keywords: ["a", "b"] })] }))!,
    );
    const obj = doc.associatedMedia[0];
    expect(obj.caption).toBe("On the panel");
    expect(obj.keywords).toBe("a, b");
    // No href/credit set on the item → no empty keys asserted.
    expect("description" in obj).toBe(false);
  });

  it("returns null for an empty gallery (emit nothing, not an empty list — PQ-5)", () => {
    expect(imageGalleryJsonLd(gallery({ items: [] }))).toBeNull();
  });

  it("escapes < so an author value cannot break out of the <script> (Orly)", () => {
    const raw = imageGalleryJsonLd(gallery({ items: [item({ caption: "</script><x>" })] }))!;
    expect(raw).not.toContain("</script>");
    expect(raw).toContain("\\u003c/script>");
  });
});
