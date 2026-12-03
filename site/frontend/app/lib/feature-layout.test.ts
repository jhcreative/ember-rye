import { describe, expect, it } from "vitest";

import { carriesFeatureLightbox, featureVariantOf } from "./feature-layout";

describe("carriesFeatureLightbox (BACKLOG-0503)", () => {
  it("is on by default for a feature tag: true, null and absent all open the lightbox", () => {
    expect(
      carriesFeatureLightbox([
        { feature_layout: true, feature_lightbox: true },
      ]),
    ).toBe(true);
    expect(
      carriesFeatureLightbox([
        { feature_layout: true, feature_lightbox: null },
      ]),
    ).toBe(true);
    expect(carriesFeatureLightbox([{ feature_layout: true }])).toBe(true);
  });
  it("is off when the feature tag says false", () => {
    expect(
      carriesFeatureLightbox([
        { feature_layout: true, feature_lightbox: false },
      ]),
    ).toBe(false);
  });
  it("reads only feature tags: a plain tag's setting never opens a cover it does not lay out", () => {
    expect(
      carriesFeatureLightbox([
        { feature_layout: false, feature_lightbox: true },
      ]),
    ).toBe(false);
    expect(
      carriesFeatureLightbox([
        { feature_lightbox: true },
        { feature_layout: true, feature_lightbox: false },
      ]),
    ).toBe(false);
    expect(
      carriesFeatureLightbox([
        { feature_layout: true, feature_lightbox: false },
        { feature_layout: true },
      ]),
    ).toBe(true);
    expect(carriesFeatureLightbox([])).toBe(false);
    expect(carriesFeatureLightbox(null)).toBe(false);
  });
});

describe("featureVariantOf (BACKLOG-0505)", () => {
  it("is image-led only when a feature tag asks for it; everything else is today's fold", () => {
    expect(
      featureVariantOf([
        { feature_layout: true, feature_variant: "image-led" },
      ]),
    ).toBe("image-led");
    expect(
      featureVariantOf([{ feature_layout: true, feature_variant: "text-led" }]),
    ).toBe("text-led");
    expect(
      featureVariantOf([
        { feature_layout: true, feature_variant: null },
        { feature_layout: true },
      ]),
    ).toBe("text-led");
    expect(
      featureVariantOf([
        { feature_layout: false, feature_variant: "image-led" },
      ]),
    ).toBe("text-led");
    expect(
      featureVariantOf([{ feature_layout: true, feature_variant: "sideways" }]),
    ).toBe("text-led");
    expect(featureVariantOf(null)).toBe("text-led");
  });
});
