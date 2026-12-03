import { expect, test, type APIRequestContext } from "@playwright/test";

import { expectOk } from "./expect-response";

// BACKLOG-0195 — the trust strip: the shop's promises, written once on the Orders tab, rendered
// on every product page under the fold as the brand's mark over a caption × N — no links, no
// clicks (John). Cold: the strip is configured through the workbench form, then read on a
// product page at desktop and phone widths.

const SLUG = `e2e-trust-${Date.now().toString(36)}`;
const CONFIG = "/api/modules/ecom/config";
const PROMISES = [
  "100% plant based ingredients",
  "Chemical & cruelty free",
  "Free shipping over $135",
  "Recycled packaging",
  "Love it or we'll make it right",
];

async function product(request: APIRequestContext): Promise<void> {
  const created = await request.post("/api/pages", {
    data: { slug: SLUG, title: "E2E Trust Oil", parent_slug: "shop", under_module_pillar: true, nav_area: "private", html: "", js: "", scss: "" },
  });
  await expectOk(created, "could not create the product");
  const id = (await created.json()).id as string;
  await expectOk(
    await request.put(`/api/modules/ecom/sellables/${id}`, {
      data: { sellable_kind: "physical_good", price_cents: 2500, currency: "USD", inventory_units: 4 },
    }),
    "could not write the extension",
  );
  await expectOk(
    await request.put(`/api/pages/shop/${SLUG}`, {
      data: {
        title: "E2E Trust Oil",
        status: "published",
        html: "",
        js: "",
        scss: "",
        content_mode: "blocks",
        blocks: [
          {
            type: "section",
            headline: { type: "h2", inlines: [{ text: "About this oil" }] },
            content: [{ type: "p", inlines: [{ type: "text", text: "The authored section, below the strip." }] }],
          },
        ],
      },
    }),
    "could not publish the product",
  );
}

test.describe.serial("BACKLOG-0195 — the trust strip", () => {
  test.beforeAll(async ({ request }) => {
    const probe = await request.get("/api/modules/ecom/checkout");
    test.skip(probe.status() === 404, "ecom module not installed on this instance");
    await expectOk(await request.put(CONFIG, { data: { trust_strip: [] } }), "could not clear the strip");
    await product(request);
  });
  test.afterAll(async ({ request }) => {
    await request.put(CONFIG, { data: { trust_strip: [] } });
    await request.delete(`/api/pages/shop/${SLUG}`);
  });

  test("no strip configured → no strip markup on the product page", async ({ page }) => {
    await page.goto(`/shop/${SLUG}`);
    await expect(page.locator(".tlr-sellable")).toBeVisible();
    await expect(page.locator(".tlr-trust")).toHaveCount(0);
  });

  test("the Orders tab's form writes the promises once; Save is disabled until dirty && valid", async ({
    page,
  }) => {
    await page.goto("/workbench/shop/x/orders");
    // The form is the section its title labels (WorkbenchSection, ADR-0105 canon rule 4).
    const form = page.getByRole("region", { name: "Product pages" });
    await expect(form).toContainText("No trust strip");
    const save = page.getByRole("button", { name: "Save trust strip" });
    await expect(save).toBeDisabled();
    for (const [i, promise] of PROMISES.entries()) {
      await page.getByRole("button", { name: "+Promise" }).click();
      await page.getByRole("textbox", { name: `Promise ${i + 1}` }).fill(promise);
    }
    await expect(save).toBeEnabled();
    // A blank sixth row is invalid → the button refuses (FORMS-02).
    await page.getByRole("button", { name: "+Promise" }).click();
    await expect(save).toBeDisabled();
    await page.getByRole("button", { name: "Remove promise 6" }).click();
    await expect(save).toBeEnabled();
    await save.click();
    await expect(page.getByRole("region", { name: "Notifications" })).toContainText("Trust strip saved");
    await expect(save).toBeDisabled();
  });

  for (const size of [
    { name: "desktop", width: 1280, height: 800, minColumns: 5 },
    { name: "phone", width: 390, height: 844, minColumns: 2 },
  ]) {
    test(`${size.name}: the strip renders the five captions as a list, mark decorative, nothing to click, under the fold, no horizontal scroll`, async ({
      page,
      request,
    }) => {
      await page.setViewportSize({ width: size.width, height: size.height });
      await page.goto(`/shop/${SLUG}`);
      const strip = page.locator("ul.tlr-trust");
      await expect(strip).toBeVisible();
      const items = strip.getByRole("listitem");
      await expect(items).toHaveCount(5);
      await expect(items.nth(1)).toContainText("Chemical & cruelty free");
      expect(await strip.locator("a, button").count()).toBe(0);
      // The mark is the SITE's own, decorative — present iff the site has one.
      const settings = await (await request.get("/api/site-settings")).json();
      // The site's mark is TOP-LEVEL on the settings read; a shop may also set its own (ecom15).
      const hasMark = Boolean(settings?.icon_mark);
      await expect(strip.locator("img.tlr-trust__mark")).toHaveCount(hasMark ? 5 : 0);
      if (hasMark) await expect(strip.locator("img.tlr-trust__mark").first()).toHaveAttribute("alt", "");
      // Under the fold, above the authored Sections.
      const fold = (await page.locator(".tlr-sellable__offer").boundingBox())!;
      const stripBox = (await strip.boundingBox())!;
      const section = (await page.getByRole("heading", { name: "About this oil" }).boundingBox())!;
      expect(stripBox.y).toBeGreaterThanOrEqual(fold.y + fold.height - 1);
      expect(section.y).toBeGreaterThanOrEqual(stripBox.y + stripBox.height - 1);
      // A grid, never a scroller: at least N columns, and the page does not scroll sideways.
      const ys = await items.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().y)));
      const firstRow = ys.filter((y) => y === ys[0]).length;
      expect(firstRow).toBeGreaterThanOrEqual(size.minColumns);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    });
  }

  // BACKLOG-0386 (DEMO-03 F-14): the Promise fields borrowed the tax table's 90px RATE cell, so
  // at 1920 the owner read "100% PL", "CHEMICA", "HAND-CR" and could not see their own promises
  // without focusing each field. Every promise must read whole in its field, at the length the
  // server allows (TRUST_STRIP_CAPTION_MAX = 40) — measured, not eyeballed: the value's rendered
  // width in the input's own font against the input's content box.
  for (const size of [
    { name: "1920 (the take)", width: 1920, height: 1080 },
    { name: "1280", width: 1280, height: 800 },
  ]) {
    test(`${size.name}: every Promise field shows its whole caption, up to the 40-character cap`, async ({
      page,
      request,
    }) => {
      const LONG = [
        "100% PLANT-BASED, NOTHING SYNTHETIC",
        "CHEMICAL & CRUELTY FREE, ALWAYS TESTED",
        "HAND-CRAFTED IN SMALL BATCHES, IN MAINE",
        "WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW", // 40 of the widest capital: the cap, worst case
      ];
      for (const caption of LONG) expect(caption.length).toBeLessThanOrEqual(40);
      await expectOk(
        await request.put(CONFIG, { data: { trust_strip: LONG.map((caption) => ({ caption })) } }),
        "could not write the long promises",
      );
      await page.setViewportSize({ width: size.width, height: size.height });
      await page.goto("/workbench/shop/x/orders");
      const form = page.getByRole("region", { name: "Product pages" });
      await expect(form.getByRole("textbox", { name: "Promise 4" })).toHaveValue(LONG[3]);
      for (const [i, caption] of LONG.entries()) {
        const field = form.getByRole("textbox", { name: `Promise ${i + 1}` });
        await field.scrollIntoViewIfNeeded();
        const fit = await field.evaluate((el) => {
          const input = el as HTMLInputElement;
          const cs = getComputedStyle(input);
          const ctx = document.createElement("canvas").getContext("2d")!;
          ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
          const text = ctx.measureText(input.value).width;
          const box = input.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
          return { text: Math.ceil(text), box: Math.floor(box) };
        });
        expect(fit.text, `Promise ${i + 1} ("${caption}") clips: ${fit.text}px of text in a ${fit.box}px box`).toBeLessThanOrEqual(
          fit.box,
        );
      }
      // Whole fields, and still no sideways scroll on the Workbench.
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    });
  }
});
