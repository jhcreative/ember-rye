/**
 * The Commerce tab's units summary tracks the variants matrix as it is edited
 * (BACKLOG-0028, v0.9.95).
 *
 * VariantsEditor reports `{ rows, countSum }` up to the Commerce tab through an effect whose
 * dependency list was silenced; 0232 memoised `combos` on `draft.sets` and listed it. A wrong
 * list here is silent: the summary keeps an old row count while the matrix beneath it has
 * changed, and the plain count field stays locked (or unlocked) against the wrong state.
 *
 * Asserted: "N across R combinations" follows every add and remove — values within a set,
 * a second set (the product of the two), a value removed, then every set removed, at which
 * point the summary goes away and the plain count field returns.
 *
 * Nothing is saved: a counted set with blank counts is an incomplete draft that never
 * reaches the backend (PQ-21). The summary is the client's own derivation, which is the
 * thing under test.
 */
import { test, expect, type APIRequestContext, type Locator } from "@playwright/test";

const SLUG = "e2e-variants-summary";

async function provision(request: APIRequestContext): Promise<void> {
  const found = await request.get(`/api/pages/shop/${SLUG}?preview=1`);
  let id: string;
  if (found.ok()) {
    id = (await found.json()).id as string;
  } else {
    const created = await request.post("/api/pages", {
      data: {
        slug: SLUG,
        title: "E2E Variants Summary",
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
    data: { sellable_kind: "physical_good", price_cents: 3000, currency: "USD", inventory_units: 6 },
  });
  expect(ext.status(), await ext.text()).toBe(200);
  const cleared = await request.put(`/api/modules/ecom/sellables/${id}/variants`, { data: { variants: [] } });
  expect(cleared.status(), await cleared.text()).toBe(200);
}

async function addValues(input: Locator, values: string[]) {
  for (const v of values) {
    await input.fill(v);
    await input.press("Enter");
  }
}

test.describe("the units summary follows the variants matrix", () => {
  test.beforeEach(async ({ page }) => {
    const probe = await page.request.get("/api/modules/ecom/checkout");
    test.skip(probe.status() === 404, "ecom module not installed on this instance");
    await provision(page.request);
    await page.goto("/");
    await page.evaluate(() => window.sessionStorage.clear());
  });

  test("add values, add a second set, remove a value, remove every set", async ({ page }) => {
    await page.goto(`/workbench/${SLUG}/x/commerce`);
    const editor = page.getByTestId("variants-editor");
    await expect(editor).toBeVisible();
    const summary = page.getByTestId("count-sum");
    const rows = editor.getByTestId("variant-row");

    // No set yet: the plain count is the control, there is no summary.
    await expect(page.locator("#commerce-inventory-units")).toBeVisible();
    await expect(summary).toHaveCount(0);

    // One set, two values → two combinations.
    await editor.getByRole("button", { name: "+Option set" }).click();
    await editor.getByLabel("Option").first().fill("size");
    await addValues(editor.getByLabel("Add a value").first(), ["small", "medium"]);
    await expect(rows).toHaveCount(2);
    await expect(summary).toContainText("across 2 combinations");
    await expect(page.locator("#commerce-inventory-units")).toHaveCount(0);

    // A third value → three.
    await addValues(editor.getByLabel("Add a value").first(), ["large"]);
    await expect(rows).toHaveCount(3);
    await expect(summary).toContainText("across 3 combinations");

    // A second set of two → the product, six. (Its control is named for what it adds.)
    await editor.getByRole("button", { name: "+Second option set" }).click();
    await editor.getByLabel("Option").nth(1).fill("colour");
    await addValues(editor.getByLabel("Add a value").nth(1), ["red", "blue"]);
    await expect(rows).toHaveCount(6);
    await expect(summary).toContainText("across 6 combinations");

    // Remove one size → 2 × 2 = four.
    await editor.getByRole("button", { name: /^Remove medium/ }).click();
    await expect(rows).toHaveCount(4);
    await expect(summary).toContainText("across 4 combinations");

    // Remove both sets → no matrix, no summary, the plain count is back.
    await editor.getByRole("button", { name: "Remove set" }).first().click();
    await expect(summary).toContainText("across 2 combinations");
    await editor.getByRole("button", { name: "Remove set" }).first().click();
    await expect(rows).toHaveCount(0);
    await expect(summary).toHaveCount(0);
    await expect(page.locator("#commerce-inventory-units")).toBeVisible();
  });
});
