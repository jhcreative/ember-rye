import { expect, test, type APIRequestContext } from "@playwright/test";

import { expectOk } from "./expect-response";

// BACKLOG-0194 — an author orders the products on the shop. The storage (`Page.sort_order`),
// the API (`PUT /api/pages/order`, parent-scoped) and both public readers existed; the
// Products console never grew the control. This proves the whole loop cold: two products,
// move the second above the first in the console, the console shows the new order only after
// the server confirmed it, and /shop's cards come back in the new order.

const A = `e2e-order-a-${Date.now().toString(36)}`;
const B = `e2e-order-b-${Date.now().toString(36)}`;

async function product(request: APIRequestContext, slug: string, title: string): Promise<void> {
  const created = await request.post("/api/pages", {
    data: { slug, title, parent_slug: "shop", under_module_pillar: true, nav_area: "private", html: "", js: "", scss: "" },
  });
  await expectOk(created, `could not create ${slug}`);
  const id = (await created.json()).id as string;
  await expectOk(
    await request.put(`/api/modules/ecom/sellables/${id}`, {
      data: { sellable_kind: "physical_good", price_cents: 1000, currency: "USD", inventory_units: 5 },
    }),
    `could not write ${slug}'s extension`,
  );
  await expectOk(
    await request.put(`/api/pages/shop/${slug}`, { data: { title, status: "published", html: "", js: "", scss: "" } }),
    `could not publish ${slug}`,
  );
}

test.beforeEach(async ({ request }) => {
  const probe = await request.get("/api/modules/ecom/checkout");
  test.skip(probe.status() === 404, "ecom module not installed on this instance");
  await product(request, A, "E2E Order Alpha");
  await product(request, B, "E2E Order Beta");
});

test.afterEach(async ({ request }) => {
  for (const slug of [A, B]) await request.delete(`/api/pages/shop/${slug}`);
});

test("AC-0194: the console moves a product up; the new order shows after the server confirms, and /shop renders it", async ({
  page,
  request,
}) => {
  const titles = async () =>
    page.getByRole("row").filter({ hasText: "E2E Order" }).locator(".tlr-page-title").allTextContents();

  await page.goto("/workbench/shop/module");
  const table = page.getByRole("table");
  await expect(table).toBeVisible();
  await expect(table.getByRole("row").filter({ hasText: "E2E Order" })).toHaveCount(2);
  // Creation order: Alpha, then Beta.
  expect(await titles()).toEqual(["E2E Order Alpha", "E2E Order Beta"]);

  // Honest order: the PUT is held; while it is pending the console still shows the old order.
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await page.route("**/api/pages/order", async (route) => {
    await held;
    await route.continue();
  });
  const beta = page.getByRole("row").filter({ hasText: "E2E Order Beta" });
  await beta.getByRole("button", { name: "Move up" }).click();
  await page.waitForTimeout(300);
  expect(await titles()).toEqual(["E2E Order Alpha", "E2E Order Beta"]);
  release();
  await expect.poll(titles).toEqual(["E2E Order Beta", "E2E Order Alpha"]);
  await page.unroute("**/api/pages/order");

  // The server holds it: the list endpoint and the public shop agree.
  const pages = (await (await request.get("/api/pages")).json()) as { slug: string; parent_slug: string | null }[];
  const shopOrder = pages.filter((p) => p.parent_slug === "shop" && [A, B].includes(p.slug)).map((p) => p.slug);
  expect(shopOrder).toEqual([B, A]);
  await page.goto("/shop");
  const cards = page.locator(".tlr-feed-product-link", { hasText: "E2E Order" });
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0)).toContainText("E2E Order Beta");
  await expect(cards.nth(1)).toContainText("E2E Order Alpha");

  // A column sort overrides the manual order: the controls stay, dimmed and inert (PQ-5).
  await page.goto("/workbench/shop/module");
  await page.getByRole("button", { name: /^Name/ }).click();
  await expect(beta.getByRole("button", { name: "Move up" })).toBeDisabled();
  await expect(beta.getByRole("group", { name: "Reorder" })).toHaveAttribute("title", "Clear the column sort to reorder");
});
