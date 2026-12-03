import { expect, test, type APIRequestContext } from "@playwright/test";

// BACKLOG-0263: on a post or a product, the Images → Galleries view opens on "On this page", and
// +Gallery used to add a row that filter hid at once (a new gallery is placed nowhere yet). The
// author pressed +Gallery and saw nothing happen. Now a gallery added in the view stays in sight
// until the view is opened again, and the "On this page" default is unchanged (AC-3).

const POST = "e2e-new-gallery-post";
const PRODUCT = "e2e-new-gallery-product";

async function item(
  request: APIRequestContext,
  pillar: "blog" | "shop",
  slug: string,
): Promise<void> {
  const found = await request.get(`/api/pages/${pillar}/${slug}?preview=1`);
  if (found.ok()) return;
  const created = await request.post("/api/pages", {
    data: {
      slug,
      title: `E2E New Gallery ${pillar}`,
      parent_slug: pillar,
      under_module_pillar: true,
      nav_area: "private",
      html: "",
      js: "",
      scss: "",
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  if (pillar === "shop") {
    const id = (await created.json()).id as string;
    const ext = await request.put(`/api/modules/ecom/sellables/${id}`, {
      data: {
        sellable_kind: "service",
        brand: null,
        price_cents: 900,
        currency: "USD",
        bookable: "offered",
      },
    });
    expect(ext.status(), await ext.text()).toBe(200);
  }
}

for (const [pillar, slug] of [
  ["blog", POST],
  ["shop", PRODUCT],
] as const) {
  test(`${pillar === "blog" ? "a post" : "a product"}: +Gallery's new row stays visible under "On this page"`, async ({
    page,
  }) => {
    await item(page.request, pillar, slug);
    await page.goto(`/workbench/${slug}/media`);
    const show = page.getByRole("radiogroup", { name: "Show" });
    await expect(
      show.getByRole("radio", { checked: true }),
      "the default is unchanged",
    ).toHaveText("On this page");
    const names = page.getByRole("textbox", { name: /^Gallery \d+ name$/ });
    const before = await names.count();
    await page.getByRole("button", { name: "+Gallery" }).click();
    await expect(names, "the new gallery's name field is in sight").toHaveCount(
      before + 1,
    );
    await expect(page.getByText("No galleries on this page yet.")).toHaveCount(
      0,
    );
    await expect(
      show.getByRole("radio", { checked: true }),
      "still On this page",
    ).toHaveText("On this page");
  });
}
