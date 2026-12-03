/**
 * v0.9.83 item 2 — the SELLABLE tab's fold band: the pitch beside the cover, authored in the
 * Section prose tool's content-only variant, saved through `PUT /sellables/{id}/fold`, and
 * rendered WHOLE beside the gallery on the product page (John, 2026-09-20: "product pages
 * should have a product hero text dedicated block … keep cover + pitch in the sellable tab").
 *
 * The one path nothing else exercises end to end: type in the band → the autosave lands →
 * the public fold shows those words, in `.tlr-sellable__pitch`, above the price. The gallery
 * chooser beside it is covered by product-gallery.spec (AC-8). The Section split it replaced
 * is asserted gone in product-reviews.spec (AC-.01).
 *
 * Hermetic (PQ-7): one published physical good under /shop, idempotent by slug.
 */
import { test, expect, type APIRequestContext } from "@playwright/test";

const SLUG = "e2e-fold-oil";
const PITCH = `Warmth, comfort and connection — typed at ${Date.now().toString(36)}.`;

async function provision(request: APIRequestContext): Promise<string> {
  const found = await request.get(`/api/pages/shop/${SLUG}?preview=1`);
  let id: string;
  if (found.ok()) {
    id = (await found.json()).id as string;
  } else {
    const created = await request.post("/api/pages", {
      data: { slug: SLUG, title: "E2E Fold Oil", parent_slug: "shop", under_module_pillar: true, nav_area: "private", html: "", js: "", scss: "" },
    });
    expect(created.status(), await created.text()).toBe(201);
    id = (await created.json()).id as string;
  }
  const ext = await request.put(`/api/modules/ecom/sellables/${id}`, {
    data: { sellable_kind: "physical_good", price_cents: 6900, currency: "USD", inventory_units: 9 },
  });
  expect(ext.status(), await ext.text()).toBe(200);
  // A previous run's pitch is cleared so this run's typing is the only thing that could show.
  const cleared = await request.put(`/api/modules/ecom/sellables/${id}/fold`, {
    data: { pitch: [], gallery_name: null },
  });
  expect(cleared.status(), await cleared.text()).toBe(200);
  const published = await request.put(`/api/pages/shop/${SLUG}`, {
    data: { title: "E2E Fold Oil", status: "published", html: "", js: "", scss: "" },
  });
  expect(published.status(), await published.text()).toBe(200);
  return id;
}

test.describe("the fold band", () => {
  test.beforeEach(async ({ page }) => {
    const probe = await page.request.get("/api/modules/ecom/checkout");
    test.skip(probe.status() === 404, "ecom module not installed on this instance");
    await provision(page.request);
  });

  test("the Sellable tab leads the bar; a pitch typed beside the cover saves and renders whole beside the gallery", async ({
    page,
  }) => {
    // The bare route IS the Sellable tab, and it is the bar's FIRST tab.
    await page.goto(`/workbench/${SLUG}`);
    const bar = page.getByRole("navigation", { name: "Page sections" });
    await expect(bar.getByRole("link").first()).toHaveText("Sellable");

    // The band: the cover control and, beside it, the pitch editor in its prose variant — no
    // headline entry, no "+ Image".
    await expect(page.getByText("Cover image", { exact: true })).toBeVisible();
    const editor = page.locator('.tlr-sec-editor-shell[data-variant="prose"]');
    await expect(editor).toBeVisible();
    await expect(editor.locator('.tlr-sec-line-text[data-addr="h"]')).toHaveCount(0);
    await expect(editor.getByRole("button", { name: /\+\s*image/i })).toHaveCount(0);

    // Type into the opening paragraph; the autosave lands as the shared "Saved" toast.
    const line = editor.locator(".tlr-sec-line-text").first();
    await line.click();
    await page.keyboard.type(PITCH);
    // The autosave lands as the shared toast (the Notifications region)…
    await expect(page.getByRole("region", { name: "Notifications" })).toContainText("Saved", {
      timeout: 10000,
    });
    // …and the server holds it as Section content nodes — the source of truth, polled, because
    // the toast fires on the PUT's response and the read is the same round trip.
    const id = await pageId(page);
    await expect(async () => {
      const read = await page.request.get(`/api/modules/ecom/sellables/${id}?preview=1`);
      const pitch = (await read.json()).pitch as { type: string; inlines: { text: string }[] }[] | null;
      expect(pitch?.[0]?.type).toBe("p");
      expect(pitch?.[0]?.inlines.map((i) => i.text).join("")).toBe(PITCH);
    }).toPass({ timeout: 10000 });

    // The public fold: the words WHOLE, in the pitch slot, above the buy row.
    await page.goto(`/shop/${SLUG}`);
    const shown = page.locator(".tlr-sellable__pitch");
    await expect(shown).toContainText(PITCH);
    const pitchTop = await shown.evaluate((el) => el.getBoundingClientRect().top);
    const buyTop = await page
      .locator(".tlr-sellable__buy")
      .evaluate((el) => el.getBoundingClientRect().top);
    expect(pitchTop).toBeLessThan(buyTop);
  });
});

async function pageId(page: import("@playwright/test").Page): Promise<string> {
  const r = await page.request.get(`/api/pages/shop/${SLUG}?preview=1`);
  return (await r.json()).id as string;
}
