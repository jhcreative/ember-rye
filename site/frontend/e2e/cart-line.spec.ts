/**
 * v0.9.83 item 1 — the cart drawer's LINE (John, 2026-09-20: "every product should have
 * thumbnail, text should NOT overlap … qty/delete inline to the right of product to keep image
 * size but make cart more compact").
 *
 * What this locks down, measured in a real browser on a cold instance:
 *   · every line has a cover cell — the product's picture, AND the add-on's (the add-on line
 *     used to be built with no picture at all; that was the coverless "Rockstar Man");
 *   · the title starts CLEAR of the picture (the 96px-column-under-a-120px-thumb overlap);
 *   · QTY, remove and price share ONE row beside the picture, and the line is not taller than
 *     the picture plus its rule — compact.
 *
 * Hermetic (PQ-7): provisions a physical good WITH a cover and an add-on WITHOUT one, both
 * under /shop, idempotent by slug. The add-on's line resolves its picture through
 * `AddonRead.image_media_id` (thumbnail → hero → gallery → block) — none here, so it gets the
 * typographic name-cover, which is still a cover cell of the same size.
 */
import { test, expect, type APIRequestContext, type Page } from "@playwright/test";

const OIL_SLUG = "e2e-cart-line-oil";
const CHAIN_SLUG = "e2e-cart-line-chain";

const PNG_2X2 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGM8UaHBwMDAxAAGABGqAWwlOJ85AAAAAElFTkSuQmCC",
  "base64",
);

async function mediaId(request: APIRequestContext): Promise<string> {
  const res = await request.post("/api/media", {
    multipart: {
      file: { name: "e2e-cart-line.png", mimeType: "image/png", buffer: PNG_2X2 },
      name: `e2e-cart-line-${Date.now()}.png`,
    },
  });
  expect(res.status(), `media upload failed: ${await res.text()}`).toBe(201);
  return (await res.json()).id as string;
}

async function ensurePage(
  request: APIRequestContext,
  slug: string,
  title: string,
  extra: Record<string, unknown>,
): Promise<string> {
  const found = await request.get(`/api/pages/shop/${slug}?preview=1`);
  if (found.ok()) return (await found.json()).id as string;
  const created = await request.post("/api/pages", {
    data: { slug, title, parent_slug: "shop", under_module_pillar: true, nav_area: "private", html: "", js: "", scss: "", ...extra },
  });
  expect(created.status(), `create ${slug}: ${await created.text()}`).toBe(201);
  return (await created.json()).id as string;
}

async function provision(request: APIRequestContext): Promise<void> {
  const chainId = await ensurePage(request, CHAIN_SLUG, "E2E Chain", {});
  const cover = await mediaId(request);
  const oilId = await ensurePage(request, OIL_SLUG, "E2E Cart Line Oil", {
    thumbnail_media_id: cover,
  });
  for (const [id, body] of [
    [chainId, { sellable_kind: "physical_good", price_cents: 800, currency: "USD", inventory_units: 50 }],
    [
      oilId,
      {
        sellable_kind: "physical_good",
        price_cents: 6900,
        currency: "USD",
        inventory_units: 9,
        addon_page_id: chainId,
      },
    ],
  ] as const) {
    const r = await request.put(`/api/modules/ecom/sellables/${id}`, { data: body });
    expect(r.status(), `sellable ${id}: ${await r.text()}`).toBe(200);
  }
  for (const [slug, title] of [
    [CHAIN_SLUG, "E2E Chain"],
    [OIL_SLUG, "E2E Cart Line Oil"],
  ] as const) {
    const r = await request.put(`/api/pages/shop/${slug}`, {
      data: { title, status: "published", html: "", js: "", scss: "" },
    });
    expect(r.status(), `publish ${slug}: ${await r.text()}`).toBe(200);
  }
}

const box = (page: Page, sel: string, nth = 0) =>
  page
    .locator(sel)
    .nth(nth)
    .evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, height: r.height };
    });

test.describe("the cart line", () => {
  test.beforeEach(async ({ page }) => {
    const probe = await page.request.get("/api/modules/ecom/checkout");
    test.skip(probe.status() === 404, "ecom module not installed on this instance");
    await provision(page.request);
  });

  test("every line has a cover cell, the title clears the picture, and the controls share one row beside it", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/shop/${OIL_SLUG}`);
    await page.evaluate(() => window.localStorage.clear());
    await page.reload();
    await expect(page.locator("[data-tlr-line]")).toBeVisible();
    // The add-on rides along as its own line.
    const addon = page.locator("[data-tlr-addon]");
    await expect(addon).toBeVisible();
    await addon.check();
    await page.locator("[data-tlr-cart-add]").click();
    await expect(page.locator("#tlr-cart-drawer")).toBeVisible();

    const lines = page.locator(".tlr-cart-line");
    await expect(lines).toHaveCount(2);
    // A cover cell on EVERY line: the oil's is its picture, the chain's the name-cover.
    await expect(page.locator(".tlr-cart-line__thumb")).toHaveCount(2);
    await expect(lines.nth(0).locator("img.tlr-cart-line__thumb")).toHaveCount(1);
    await expect(lines.nth(1).locator(".tlr-cart-line__thumb--type")).toHaveText("E2E Chain");

    for (const i of [0, 1]) {
      const thumb = await box(page, ".tlr-cart-line .tlr-cart-line__thumb", i);
      const title = await box(page, ".tlr-cart-line .tlr-cart-line__title", i);
      const line = await box(page, ".tlr-cart-line", i);
      // 120px square, and the title starts to the RIGHT of it — no overlap.
      expect(Math.round(thumb.right - thumb.left)).toBe(120);
      expect(Math.round(thumb.height)).toBe(120);
      expect(title.left).toBeGreaterThanOrEqual(thumb.right + 8);
      // Compact: the line is the picture plus its rule and padding, not a second row of controls.
      expect(line.height).toBeLessThanOrEqual(120 + 24);
      // QTY, remove and price on ONE row: their vertical centres agree within a few px.
      const stepper = await box(page, ".tlr-cart-line .tlr-cart-line__stepper", i);
      const remove = await box(page, ".tlr-cart-line .tlr-cart-line__remove", i);
      const price = await box(page, ".tlr-cart-line .tlr-cart-line__price", i);
      const mid = (b: { top: number; bottom: number }) => (b.top + b.bottom) / 2;
      expect(Math.abs(mid(stepper) - mid(remove))).toBeLessThanOrEqual(6);
      expect(Math.abs(mid(stepper) - mid(price))).toBeLessThanOrEqual(12);
      // The price is the money column's right edge — right of the remove control.
      expect(price.left).toBeGreaterThan(remove.right);
    }
  });
});
