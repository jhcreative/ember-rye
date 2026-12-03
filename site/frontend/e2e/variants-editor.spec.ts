/**
 * BACKLOG-0177 — the variants editor, end to end: an author names an option set and its
 * values on the Commerce tab, the matrix appears, counts are typed, the whole set autosaves
 * through `PUT /sellables/{id}/variants`, and the storefront sells the combination (the
 * selector renders the values; the API holds the rows). The sellable-level count becomes the
 * rows' sum (AC-M2g.11).
 *
 * Hermetic (PQ-7): a published physical good under /shop, created the module way, idempotent
 * by slug; its variants cleared at the start so this run's typing is the only thing that
 * could show.
 */
import { test, expect, type APIRequestContext } from "@playwright/test";

const SLUG = "e2e-variants-pendant";

async function provision(request: APIRequestContext): Promise<string> {
  const found = await request.get(`/api/pages/shop/${SLUG}?preview=1`);
  let id: string;
  if (found.ok()) {
    id = (await found.json()).id as string;
  } else {
    const created = await request.post("/api/pages", {
      data: {
        slug: SLUG,
        title: "E2E Pendant",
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
    data: { sellable_kind: "physical_good", price_cents: 4500, currency: "USD", inventory_units: 7 },
  });
  expect(ext.status(), await ext.text()).toBe(200);
  const cleared = await request.put(`/api/modules/ecom/sellables/${id}/variants`, {
    data: { variants: [] },
  });
  expect(cleared.status(), await cleared.text()).toBe(200);
  const published = await request.put(`/api/pages/shop/${SLUG}`, {
    data: { title: "E2E Pendant", status: "published", html: "", js: "", scss: "" },
  });
  expect(published.status(), await published.text()).toBe(200);
  return id;
}

const PNG_2X2 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGM8UaHBwMDAxAAGABGqAWwlOJ85AAAAAElFTkSuQmCC",
  "base64",
);

async function mediaId(request: APIRequestContext, tag: string, name?: string): Promise<string> {
  const res = await request.post("/api/media", {
    multipart: {
      file: { name: `e2e-variations-${tag}.png`, mimeType: "image/png", buffer: PNG_2X2 },
      name: name ?? `e2e-variations-${tag}-${Date.now()}.png`,
    },
  });
  expect(res.status(), `media upload failed: ${await res.text()}`).toBe(201);
  return (await res.json()).id as string;
}

test.describe("the variants editor", () => {
  test.beforeEach(async ({ page }) => {
    const probe = await page.request.get("/api/modules/ecom/checkout");
    test.skip(probe.status() === 404, "ecom module not installed on this instance");
  });

  test("an option set typed on the Commerce tab becomes a matrix, autosaves as the whole set, and sells on the storefront", async ({
    page,
  }) => {
    const id = await provision(page.request);
    await page.goto(`/workbench/${SLUG}/x/commerce`);
    const editor = page.getByTestId("variants-editor");
    await expect(editor).toBeVisible();

    // Before any set: the plain count is editable.
    await expect(page.locator("#commerce-inventory-units")).toBeVisible();

    await editor.getByRole("button", { name: "+Option set" }).click();
    await editor.getByLabel("Option").fill("metal");
    const value = editor.getByLabel("Add a value");
    await value.fill("sterling silver");
    await value.press("Enter");
    await value.fill("gold vermeil");
    await editor.getByRole("button", { name: "+Value" }).click();

    // The matrix is GENERATED — two rows — and nothing has been saved yet: a counted facet
    // needs every count (the incomplete draft never reaches the backend, PQ-21).
    const rows = editor.getByTestId("variant-row");
    await expect(rows).toHaveCount(2);
    await expect(editor.getByRole("status")).toContainText(/a count/);

    await editor.getByLabel("Count — sterling silver").fill("5");
    await editor.getByLabel("Count — gold vermeil").fill("2");
    await editor.getByLabel("Price — gold vermeil").fill("52.00");

    // The autosave lands (the shared toast) and the API holds the whole set.
    await expect(page.getByRole("region", { name: "Notifications" })).toContainText("Saved", {
      timeout: 10000,
    });
    await expect(async () => {
      const read = await page.request.get(`/api/modules/ecom/sellables/${id}?preview=1`);
      const body = (await read.json()) as {
        option_sets: { key: string; values: string[] }[];
        variants: { options: { value: string }[]; price_override_cents: number | null; count_available: number | null }[];
      };
      expect(body.option_sets.map((s) => [s.key, s.values])).toEqual([["metal", ["sterling silver", "gold vermeil"]]]);
      expect(body.variants.map((v) => [v.options[0].value, v.price_override_cents, v.count_available])).toEqual([
        ["sterling silver", null, 5],
        ["gold vermeil", 5200, 2],
      ]);
    }).toPass({ timeout: 10000 });

    // AC-M2g.11 — the sellable-level count is now the rows' sum, read-only.
    await expect(page.getByTestId("count-sum")).toContainText("7 across 2 combinations");
    await expect(page.locator("#commerce-inventory-units")).toHaveCount(0);

    // The storefront sells the combination the author just made.
    await page.goto(`/shop/${SLUG}`);
    const select = page.locator("[data-tlr-variant]");
    await expect(select).toBeVisible();
    await expect(select.locator("option")).toHaveText([/sterling silver/, /gold vermeil/]);
    await select.selectOption("gold vermeil");
    await expect(page.locator(".tlr-sellable__price").first()).toContainText("52.00");
  });

  // ECOM-VAR-01 — variations. The API is seeded directly (the editor's write is the same body
  // the first test proved); what this test proves is the STOREFRONT and the CART: the picture
  // follows the choice (AC-VAR.2/.3), and a price-only value rides on the price without a row.
  test("the picture follows the chosen value on the fold and in the cart; a price-only set adds to the price", async ({
    page,
  }) => {
    const id = await provision(page.request);
    const cover = await mediaId(page.request, "cover");
    const gold = await mediaId(page.request, "gold");
    // The page's cover, so "back to the cover" is observable.
    const covered = await page.request.put(`/api/pages/shop/${SLUG}`, {
      data: { title: "E2E Pendant", status: "published", thumbnail_media_id: cover, html: "", js: "", scss: "" },
    });
    expect(covered.status(), await covered.text()).toBe(200);
    const seeded = await page.request.put(`/api/modules/ecom/sellables/${id}/variants`, {
      data: {
        variants: [
          { option_1_key: "metal", option_1_value: "sterling silver", count_available: 5 },
          { option_1_key: "metal", option_1_value: "gold vermeil", count_available: 2, price_cents: 5200 },
        ],
        price_only_key: "engraving",
        option_values: [
          { key: "metal", value: "gold vermeil", image_media_id: gold },
          { key: "engraving", value: "none" },
          { key: "engraving", value: "initials", price_delta_cents: 1000 },
        ],
      },
    });
    expect(seeded.status(), await seeded.text()).toBe(200);

    await page.goto(`/shop/${SLUG}`);
    const metal = page.locator('[data-tlr-variant="metal"]');
    const engraving = page.locator('[data-tlr-variant="engraving"]');
    await expect(metal).toBeVisible();
    await expect(engraving).toBeVisible();
    const choice = page.locator("[data-tlr-choice-cover]");
    const standIn = page.locator("[data-tlr-default-cover]");

    // Silver is preselected (author order): the COVER shows, the choice picture waits hidden.
    await expect(standIn).toBeVisible();
    await expect(choice).toBeHidden();
    await expect(page.locator(".tlr-sellable__price").first()).toContainText("45.00");

    // Gold: the picture follows — and no media id is anywhere in a style attribute (R3).
    await metal.selectOption("gold vermeil");
    await expect(choice).toBeVisible();
    await expect(choice).toHaveAttribute("src", `/api/media/${gold}?w=400`);
    await expect(standIn).toBeHidden();
    expect(await page.locator(`[style*="${gold}"]`).count()).toBe(0);

    // Engraving adds to the price of whichever combination is chosen: gold 52 + 10.
    await engraving.selectOption("initials");
    await expect(page.locator(".tlr-sellable__price").first()).toContainText("62.00");
    await metal.selectOption("sterling silver");
    await expect(page.locator(".tlr-sellable__price").first()).toContainText("55.00");
    await expect(choice).toBeHidden();
    await expect(standIn).toBeVisible();

    // Add gold + initials: the cart line's thumb is the GOLD picture and its price the full one.
    await metal.selectOption("gold vermeil");
    await page.locator("[data-tlr-cart-add]").click();
    const line = page.locator(".tlr-cart-line").first();
    await expect(line).toBeVisible();
    await expect(line.locator(".tlr-cart-line__thumb")).toHaveAttribute("src", `/api/media/${gold}?w=400`);
    await expect(line).toContainText("62.00");
    await expect(line).toContainText("initials");
  });

  test("the editor switches a set to price-only and takes a value's picture through the shared picker", async ({
    page,
  }) => {
    const id = await provision(page.request);
    const goldName = `e2e-variations-gold-editor-${Date.now()}.png`;
    const gold = await mediaId(page.request, "gold-editor", goldName);
    const seeded = await page.request.put(`/api/modules/ecom/sellables/${id}/variants`, {
      data: {
        variants: [
          { option_1_key: "metal", option_1_value: "sterling silver", count_available: 5 },
          { option_1_key: "metal", option_1_value: "gold vermeil", count_available: 2 },
        ],
      },
    });
    expect(seeded.status(), await seeded.text()).toBe(200);

    await page.goto(`/workbench/${SLUG}/x/commerce`);
    const editor = page.getByTestId("variants-editor");
    await expect(editor).toBeVisible();

    // A second set, switched off "Counts stock": the matrix keeps its two rows; the set gets
    // a value · adds table instead of doubling the matrix (AC-VAR.5).
    await editor.getByRole("button", { name: "+Second option set" }).click();
    await editor.getByLabel("Second option").fill("engraving");
    const value = editor.getByLabel("Add a value").nth(1);
    await value.fill("none");
    await value.press("Enter");
    await value.fill("initials");
    await value.press("Enter");
    await expect(editor.getByTestId("variant-row")).toHaveCount(4);
    await editor.getByLabel("Counts stock").nth(1).uncheck();
    await expect(editor.getByTestId("variant-row")).toHaveCount(2);
    await expect(editor.getByTestId("adjustment-row")).toHaveCount(2);
    await editor.getByLabel("Adds — initials").fill("10.00");

    // A picture on gold, through the shared ImagePicker (the library holds the upload above).
    await editor.getByRole("button", { name: "Add picture — gold vermeil" }).click();
    const picker = page.getByRole("listbox", { name: /choose an image from the library/i });
    await expect(picker).toBeVisible();
    await picker.getByRole("option", { name: new RegExp(goldName, "i") }).first().click();
    await page.getByRole("button", { name: /^use image$/i }).click();
    await expect(editor.getByTestId("value-picture-gold vermeil")).toBeVisible();

    await expect(page.getByRole("region", { name: "Notifications" })).toContainText("Saved", {
      timeout: 10000,
    });
    await expect(async () => {
      const read = await page.request.get(`/api/modules/ecom/sellables/${id}?preview=1`);
      const body = (await read.json()) as {
        price_only_key: string | null;
        option_sets: { key: string; counts: boolean; details: { value: string; image_media_id: string | null; price_delta_cents: number }[] }[];
        variants: unknown[];
        offers: unknown[];
      };
      expect(body.price_only_key).toBe("engraving");
      expect(body.variants).toHaveLength(2);
      expect(body.offers).toHaveLength(4);
      expect(body.option_sets.map((s) => [s.key, s.counts])).toEqual([["metal", true], ["engraving", false]]);
      expect(body.option_sets[0].details.find((d) => d.value === "gold vermeil")?.image_media_id).toBe(gold);
      expect(body.option_sets[1].details.map((d) => d.price_delta_cents)).toEqual([0, 1000]);
    }).toPass({ timeout: 10000 });
  });
});
