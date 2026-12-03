/**
 * The Commerce tab's save, in its three endings (BACKLOG-0028, v0.9.95).
 *
 * `CommerceTab.save` had a silenced `exhaustive-deps`; 0232 listed the four form methods it
 * calls and the toast. A wrong list there fails silently in one of three ways — a success
 * that never re-baselines (the field stays dirty and re-saves forever), a 422 whose message
 * never reaches the field, or a failure that shows nothing and lets the author believe the
 * work was stored (DOD-5). Each ending is asserted on its own:
 *
 *   1. success — "Saved", and the API holds the value;
 *   2. a 422 naming a field — the message lands ON that field (aria-invalid + its text), and
 *      the toast says to check the highlighted fields;
 *   3. a 500 — the failure toast states the status.
 *
 * Endings 2 and 3 are forced with page.route on the sellable PUT, so they are deterministic
 * and need no bad data on the server.
 */
import { test, expect, type APIRequestContext, type Page } from "@playwright/test";

const SLUG = "e2e-commerce-save";

async function provision(request: APIRequestContext): Promise<string> {
  const found = await request.get(`/api/pages/shop/${SLUG}?preview=1`);
  let id: string;
  if (found.ok()) {
    id = (await found.json()).id as string;
  } else {
    const created = await request.post("/api/pages", {
      data: {
        slug: SLUG,
        title: "E2E Commerce Save",
        parent_slug: "shop",
        under_module_pillar: true,
        nav_area: "private",
        html: "",
        js: "",
        scss: "",
      },
    });
    expect(created.status(), await created.text()).toBe(201);
    id = (await created.json()).id as string;
  }
  const ext = await request.put(`/api/modules/ecom/sellables/${id}`, {
    data: { sellable_kind: "physical_good", price_cents: 2500, currency: "USD", inventory_units: 4, sku: null },
  });
  expect(ext.status(), await ext.text()).toBe(200);
  const cleared = await request.put(`/api/modules/ecom/sellables/${id}/variants`, { data: { variants: [] } });
  expect(cleared.status(), await cleared.text()).toBe(200);
  return id;
}

const toasts = (page: Page) => page.getByRole("region", { name: "Notifications" });

async function openCommerce(page: Page) {
  await page.goto("/");
  await page.evaluate(() => window.sessionStorage.clear());
  await page.goto(`/workbench/${SLUG}/x/commerce`);
  const sku = page.getByRole("textbox", { name: "SKU" });
  await expect(sku).toBeVisible();
  return sku;
}

test.describe("the Commerce tab's save", () => {
  let id = "";

  test.beforeEach(async ({ page }) => {
    const probe = await page.request.get("/api/modules/ecom/checkout");
    test.skip(probe.status() === 404, "ecom module not installed on this instance");
    id = await provision(page.request);
  });

  test("a valid edit autosaves: 'Saved', the field re-baselines, and the API holds it", async ({ page }) => {
    const sku = await openCommerce(page);
    const value = `E2E-SKU-${Date.now()}`;
    await sku.fill(value);

    await expect(toasts(page)).toContainText("Saved", { timeout: 10000 });
    await expect(async () => {
      const read = await page.request.get(`/api/modules/ecom/sellables/${id}?preview=1`);
      expect(((await read.json()) as { sku: string | null }).sku).toBe(value);
    }).toPass({ timeout: 10000 });

    // Re-baselined: no second PUT follows once the value is stored (a dirty-forever form
    // would keep autosaving the same value).
    let puts = 0;
    page.on("request", (r) => {
      if (r.method() === "PUT" && r.url().includes(`/sellables/${id}`) && !r.url().includes("/variants")) puts++;
    });
    await page.waitForTimeout(2500);
    expect(puts, "the saved form kept re-saving").toBe(0);
    await expect(sku).not.toHaveAttribute("aria-invalid", "true");
  });

  test("a 422 naming a field lands ON that field, and the toast points at it", async ({ page }) => {
    await page.route(`**/api/modules/ecom/sellables/${id}`, async (route) => {
      if (route.request().method() !== "PUT") return route.fallback();
      await route.fulfill({
        status: 422,
        contentType: "application/json",
        body: JSON.stringify({ detail: [{ loc: ["body", "sku"], msg: "That SKU is already used by another product.", type: "value_error" }] }),
      });
    });
    const sku = await openCommerce(page);
    await sku.fill(`E2E-DUP-${Date.now()}`);

    await expect(sku).toHaveAttribute("aria-invalid", "true", { timeout: 10000 });
    await expect(page.getByText("That SKU is already used by another product.")).toBeVisible();
    await expect(toasts(page)).toContainText("Not saved — check the highlighted fields.");
  });

  test("a server failure is LOUD: the toast states the status, nothing claims 'Saved'", async ({ page }) => {
    await page.route(`**/api/modules/ecom/sellables/${id}`, async (route) => {
      if (route.request().method() !== "PUT") return route.fallback();
      await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "INTERNAL", message: "boom" } }) });
    });
    const sku = await openCommerce(page);
    await sku.fill(`E2E-FAIL-${Date.now()}`);

    await expect(toasts(page)).toContainText("Not saved — the server said 500.", { timeout: 10000 });
    // Case-sensitive: "Not saved" never contains "Saved"; a success toast would.
    await expect(toasts(page)).not.toContainText("Saved");
  });
});
