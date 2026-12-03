/**
 * v0.9.83 items 3 + 4 — the Images tab as two SECONDARY ROUTE TABS, Galleries first, each one
 * pane under a sticky bar; and the "On this page" default on a module item (John,
 * 2026-09-20: "use secondary tabs UI for images, galleries … each tab should have fixed bar
 * at top with 'on this page/all' plus text search box on the images tab … make the galleries
 * tab come first and make it also default to 'on this page'").
 *
 * On a PRODUCT (a module item): /media lands on Galleries with "On this page" checked;
 * /media/images shows the library with "On this page" checked AND the search box present.
 * On a PLAIN page: both open on "All". The bar is sticky: after scrolling the panel, the
 * secondary tabs are still at the panel's top.
 *
 * Hermetic (PQ-7): a published physical good under /shop, idempotent by slug; the plain page
 * is the scaffold's own `about`.
 */
import { test, expect, type APIRequestContext, type Page } from "@playwright/test";

const SLUG = "e2e-images-tabs-oil";

async function provision(request: APIRequestContext): Promise<void> {
  const found = await request.get(`/api/pages/shop/${SLUG}?preview=1`);
  if (found.ok()) return;
  const created = await request.post("/api/pages", {
    data: { slug: SLUG, title: "E2E Images Tabs Oil", parent_slug: "shop", under_module_pillar: true, nav_area: "private", html: "", js: "", scss: "" },
  });
  expect(created.status(), await created.text()).toBe(201);
  const id = (await created.json()).id as string;
  const ext = await request.put(`/api/modules/ecom/sellables/${id}`, {
    data: { sellable_kind: "physical_good", price_cents: 1200, currency: "USD", inventory_units: 3 },
  });
  expect(ext.status(), await ext.text()).toBe(200);
}

const checkedSegment = (page: Page) =>
  page.getByRole("radiogroup", { name: "Show" }).getByRole("radio", { checked: true });

test.describe("the Images tab's secondary tabs", () => {
  test("on a product: Galleries leads and opens on 'On this page'; Images has the search box and opens on 'On this page'", async ({
    page,
  }) => {
    const probe = await page.request.get("/api/modules/ecom/checkout");
    test.skip(probe.status() === 404, "ecom module not installed on this instance");
    await provision(page.request);

    await page.goto(`/workbench/${SLUG}/media`);
    const tabs = page.getByRole("navigation", { name: "Image sections" });
    await expect(tabs.getByRole("link").first()).toHaveText("Galleries");
    await expect(tabs.getByRole("link", { name: "Galleries" })).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("heading", { name: /^galleries$/i })).toBeVisible();
    await expect(checkedSegment(page)).toHaveText("On this page");
    await expect(page.getByRole("button", { name: "+Gallery" })).toBeVisible();

    await tabs.getByRole("link", { name: "Images" }).click();
    await expect(page).toHaveURL(new RegExp(`/workbench/${SLUG}/media/images$`));
    await expect(page.getByRole("heading", { name: /^images$/i })).toBeVisible();
    await expect(checkedSegment(page)).toHaveText("On this page");
    await expect(page.getByRole("searchbox", { name: "Search images" })).toBeVisible();
  });

  test("on a plain page both views open on 'All', and the bar stays at the top while the list scrolls", async ({
    page,
  }) => {
    await page.goto("/workbench/about/media");
    await expect(checkedSegment(page)).toHaveText("All");
    await page.goto("/workbench/about/media/images");
    await expect(checkedSegment(page)).toHaveText("All");

    // Sticky: scroll the editor's frame and the secondary bar is still at its top edge.
    const panel = page.locator(".tlr-admin-tabpanel").first();
    const barTopBefore = await page
      .locator(".tlr-media-tabs-bar")
      .evaluate((el) => el.getBoundingClientRect().top);
    await panel.evaluate((el) => el.scrollTo(0, 600));
    const barTopAfter = await page
      .locator(".tlr-media-tabs-bar")
      .evaluate((el) => el.getBoundingClientRect().top);
    expect(Math.abs(barTopAfter - barTopBefore)).toBeLessThanOrEqual(1);
  });
});
