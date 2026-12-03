// v1.1.6 cold review M-1: a module's Product node states the page's Facts rows as
// `additionalProperty` (BACKLOG-0506). Red on the lane head: `withFactsProperties` had no caller
// outside its own tests, so the ecom Product node of a page with a Facts block carried none.
import { describe, expect, it, vi } from "vitest";

vi.mock("../modules/index", () => ({
  moduleRegistry: {
    shop: {
      pageJsonLd: async () => [
        {
          "@context": "https://schema.org",
          "@type": "Product",
          name: "Facts Ring",
        },
        {
          "@context": "https://schema.org",
          "@type": "Service",
          name: "Fitting",
        },
      ],
    },
  },
}));

import { moduleJsonLdFor } from "./render-page-module.server";
import type { PageRead } from "./render-page-common.server";

const PLATE = {
  type: "facts",
  rows: [
    {
      label: "Metals",
      values: [{ text: "18k yellow gold" }, { text: "Sterling silver" }],
    },
    { label: "Stones", values: [{ text: "Montana sapphire" }] },
  ],
};

const pageWith = (over: Partial<PageRead>): PageRead =>
  ({
    id: "p-1",
    slug: "facts-ring",
    title: "Facts Ring",
    parent_slug: "shop",
    status: "published",
    content_mode: "blocks",
    blocks: [],
    tags: [],
    ...over,
  }) as unknown as PageRead;

const nodes = async (page: PageRead) =>
  (await moduleJsonLdFor(page, () => ({}) as never)).map((s) => JSON.parse(s));

describe("moduleJsonLdFor: Facts reach the Product node (M-1)", () => {
  it("states each Facts row as a PropertyValue on the Product, and none on the Service", async () => {
    const [product, service] = await nodes(
      pageWith({ blocks: [PLATE] as unknown as PageRead["blocks"] }),
    );
    expect(product.additionalProperty).toEqual([
      {
        "@type": "PropertyValue",
        name: "Metals",
        value: "18k yellow gold, Sterling silver",
      },
      { "@type": "PropertyValue", name: "Stones", value: "Montana sapphire" },
    ]);
    expect(service).not.toHaveProperty("additionalProperty");
  });

  it("a page without Facts states nothing new", async () => {
    const [product] = await nodes(pageWith({}));
    expect(product).toEqual({
      "@context": "https://schema.org",
      "@type": "Product",
      name: "Facts Ring",
    });
  });

  it("a code-mode page states nothing from its blocks", async () => {
    const [product] = await nodes(
      pageWith({
        content_mode: "code",
        blocks: [PLATE] as unknown as PageRead["blocks"],
      }),
    );
    expect(product).not.toHaveProperty("additionalProperty");
  });
});
