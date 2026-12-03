/**
 * BACKLOG-0385 (DEMO-03 F-15) — closing the cart drawer keeps the reader's place.
 *
 * Found on camera (DEMO-03 take-12, 39.7 s; probed at 1920×1080 on rsb-demo @ dfbdfa84): a
 * reader at scrollY 400 opened the cart, clicked "Close cart", and the page jumped to the top.
 * `closeDrawer` hands focus back to the cart button, which lives in the header; `focus()`
 * scrolls its target into view by default, so a reader halfway down a product page was thrown
 * back to the header they had scrolled past.
 *
 * What this locks down, in a real browser on a cold instance: with the page scrolled to 400,
 * the drawer opened by the add button AND by the header's cart button, then closed by "Close
 * cart" AND by Escape, scrollY is still 400 — and focus still lands on the cart button, so the
 * keyboard user's return path (PQ-6) is kept, not traded away for the scroll.
 *
 * Hermetic (PQ-7): provisions one physical good under /shop with enough authored sections to
 * scroll, idempotent by slug.
 */
import { test, expect, type APIRequestContext, type Page } from "@playwright/test";

import { expectOk } from "./expect-response";

const SLUG = "e2e-cart-scroll-oil";
const TITLE = "E2E Cart Scroll Oil";
const SCROLL_Y = 400;

// Enough authored copy that a 1080px-tall window has well over 400px to scroll at any width.
const SECTIONS = Array.from({ length: 8 }, (_, i) => ({
  type: "section",
  headline: { type: "h2", inlines: [{ text: `About this oil, part ${i + 1}` }] },
  content: Array.from({ length: 4 }, () => ({
    type: "p",
    inlines: [
      {
        type: "text",
        text: "A paragraph of the product's own story, long enough to wrap onto several lines so the page has somewhere to scroll to.",
      },
    ],
  })),
}));

async function provision(request: APIRequestContext): Promise<void> {
  const found = await request.get(`/api/pages/shop/${SLUG}?preview=1`);
  let id: string;
  if (found.ok()) {
    id = (await found.json()).id as string;
  } else {
    const created = await request.post("/api/pages", {
      data: { slug: SLUG, title: TITLE, parent_slug: "shop", under_module_pillar: true, nav_area: "private", html: "", js: "", scss: "" },
    });
    await expectOk(created, `could not create ${SLUG}`);
    id = (await created.json()).id as string;
  }
  await expectOk(
    await request.put(`/api/modules/ecom/sellables/${id}`, {
      data: { sellable_kind: "physical_good", price_cents: 4200, currency: "USD", inventory_units: 20 },
    }),
    "could not write the extension",
  );
  await expectOk(
    await request.put(`/api/pages/shop/${SLUG}`, {
      data: { title: TITLE, status: "published", html: "", js: "", scss: "", content_mode: "blocks", blocks: SECTIONS },
    }),
    "could not publish the product",
  );
}

const scrollY = (page: Page) => page.evaluate(() => Math.round(window.scrollY));

/** Scroll by script, not by a Playwright action — an action scrolls its own target into view,
 *  which is exactly the movement this spec must not introduce. */
async function scrollTo(page: Page, y: number): Promise<void> {
  await page.evaluate((top) => window.scrollTo({ top, behavior: "instant" }), y);
  await expect.poll(() => scrollY(page)).toBe(y);
}

test.describe("BACKLOG-0385 — closing the cart keeps the reader's place", () => {
  test.beforeEach(async ({ page }) => {
    const probe = await page.request.get("/api/modules/ecom/checkout");
    test.skip(probe.status() === 404, "ecom module not installed on this instance");
    await provision(page.request);
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto(`/shop/${SLUG}`);
    await page.evaluate(() => window.localStorage.clear());
    await page.reload();
    await expect(page.locator("[data-tlr-line]")).toBeVisible();
    const room = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
    expect(room, "the fixture page must be tall enough to scroll to 400").toBeGreaterThan(SCROLL_Y + 100);
  });

  test("Close cart: scrolled to 400 with the drawer open, closing leaves the page at 400 and focus on the cart button", async ({
    page,
  }) => {
    await page.locator("[data-tlr-cart-add]").click();
    const drawer = page.locator("#tlr-cart-drawer");
    await expect(drawer).toBeVisible();
    // The drawer is fixed and does not lock the page, so the reader can scroll behind it —
    // that is how the take reached 400 with the drawer open.
    await scrollTo(page, SCROLL_Y);

    await page.getByRole("button", { name: "Close cart" }).click();
    await expect(drawer).toBeHidden();
    expect(await scrollY(page)).toBe(SCROLL_Y);
    await expect(page.locator("#tlr-cart-button")).toBeFocused();
  });

  test("opened from the header's cart button at 400, closed with Escape: still 400", async ({ page }) => {
    await page.locator("[data-tlr-cart-add]").click();
    await expect(page.locator("#tlr-cart-drawer")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("#tlr-cart-drawer")).toBeHidden();

    await scrollTo(page, SCROLL_Y);
    // Open as the reader does from where they are — a click on the button by script, so the
    // harness does not scroll the header into view first.
    await page.evaluate(() => document.getElementById("tlr-cart-button")?.click());
    await expect(page.locator("#tlr-cart-drawer")).toBeVisible();
    expect(await scrollY(page)).toBe(SCROLL_Y);

    await page.keyboard.press("Escape");
    await expect(page.locator("#tlr-cart-drawer")).toBeHidden();
    expect(await scrollY(page)).toBe(SCROLL_Y);
    await expect(page.locator("#tlr-cart-button")).toBeFocused();
  });
});
