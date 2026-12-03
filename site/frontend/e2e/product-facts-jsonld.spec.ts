import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

// v1.1.6 cold review M-1 (Angela's ruling for Madi): the 0506 Facts hook is WIRED. A product page
// with a Facts block states each row on its Product node as an `additionalProperty`
// PropertyValue; a product page without one states nothing new.
//
// Red on the lane head (64652d85): `withFactsProperties` had no caller, so the Product node of a
// page with a Facts block carried no `additionalProperty`.
//
// A module spec (modules/ecom/frontend-react/e2e): vendored only into an instance with `ecom`, so
// it needs no "module absent" skip.

const WITH = "e2e-facts-product";
const WITHOUT = "e2e-facts-product-none";

const SECTION = {
  type: "section",
  headline: { type: "h2", inlines: [{ text: "About the ring" }] },
  content: [{ type: "p", inlines: [{ text: "Made from a family's gold." }] }],
};
const PLATE = {
  type: "facts",
  rows: [
    {
      label: "Metals",
      values: [
        { text: "18k yellow gold", href: "/metals/gold" },
        { text: "Sterling silver" },
      ],
    },
    { label: "Stones", values: [{ text: "Montana sapphire" }] },
  ],
};

async function provision(
  request: APIRequestContext,
  slug: string,
  blocks: unknown[],
): Promise<void> {
  const found = await request.get(`/api/pages/shop/${slug}?preview=1`);
  let pageId: string;
  if (found.ok()) {
    pageId = (await found.json()).id as string;
  } else {
    const created = await request.post("/api/pages", {
      data: {
        slug,
        title: "Facts Ring",
        html: "",
        js: "",
        scss: "",
        nav_area: "private",
        parent_slug: "shop",
        under_module_pillar: true,
      },
    });
    expect(
      created.ok(),
      `could not create the product page: ${await created.text()}`,
    ).toBeTruthy();
    pageId = (await created.json()).id as string;
  }
  {
    const res = await request.put(`/api/pages/shop/${slug}`, {
      data: {
        title: "Facts Ring",
        html: "",
        js: "",
        scss: "",
        status: "published",
        content_mode: "blocks",
        blocks,
      },
    });
    expect(
      res.ok(),
      `${"could not put the product page"}: ${await res.text()}`,
    ).toBeTruthy();
  }
  {
    const res = await request.put(`/api/modules/ecom/sellables/${pageId}`, {
      data: {
        sellable_kind: "physical_good",
        price_cents: 42000,
        currency: "USD",
        inventory_units: 1,
        gallery_name: null,
      },
    });
    expect(
      res.ok(),
      `${"could not save the sellable"}: ${await res.text()}`,
    ).toBeTruthy();
  }
}

const productNode = (page: Page) =>
  page.evaluate(() => {
    for (const s of document.querySelectorAll(
      'script[type="application/ld+json"]',
    )) {
      const d = JSON.parse(s.textContent ?? "{}");
      if (d["@type"] === "Product") return d as Record<string, unknown>;
    }
    return null;
  });

test.describe("v1.1.6 M-1 a product's Facts are its additionalProperty", () => {
  test("a product page with a Facts block states each row as a PropertyValue", async ({
    page,
  }) => {
    await provision(page.request, WITH, [SECTION, PLATE]);
    await page.goto(`/shop/${WITH}`);
    await expect(page.locator("dl.tlr-facts")).toHaveCount(1);
    const product = await productNode(page);
    expect(product, "the page states no Product node").not.toBeNull();
    expect(product!.additionalProperty).toEqual([
      {
        "@type": "PropertyValue",
        name: "Metals",
        value: "18k yellow gold, Sterling silver",
      },
      { "@type": "PropertyValue", name: "Stones", value: "Montana sapphire" },
    ]);
  });

  test("a product page without one states nothing new", async ({ page }) => {
    await provision(page.request, WITHOUT, [SECTION]);
    await page.goto(`/shop/${WITHOUT}`);
    const product = await productNode(page);
    expect(product, "the page states no Product node").not.toBeNull();
    expect(product).not.toHaveProperty("additionalProperty");
  });
});
