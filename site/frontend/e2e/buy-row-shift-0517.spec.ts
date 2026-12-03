import { expect, test, type APIRequestContext } from "@playwright/test";

// BACKLOG-0517: the product buy row stops shifting the page on a phone.
//
// The quantity box and the two verbs arrive `hidden` and the cart's script reveals them (a cart
// cannot work without JavaScript, PQ-5). cart.scss reserved one 44px row for them; at 320 the
// row wraps to two, so the reveal grew the detail column and pushed everything under it down
// after first paint (0.0158 page-wide on v1.1.5). The fix lays the group out from the first
// paint, invisible, and the reveal only makes it visible: nothing moves.
//
// Observed from before the document parses (an init script), buffered, at 320, 390 and 1440. The
// product has no photograph, so no image decode can shift the page or hide a broken reserve.
// The assertion is NO SHIFT AT OR BELOW THE BUY ROW: no source inside the sellable, the rail, a
// Section or the footer (on v1.1.7: 0.0141 at 390, sources the lead Section, the footer and the
// rail). The page header's own 1–3px font-swap shift (the eyebrow, the title, the nav; about
// 0.0001 at every width, on v1.1.7 too) is BACKLOG-0523's, not this ticket's; the page-wide figure
// rides along in the message so it stays visible until 0523 takes it to 0.
//
// Hermetic (PQ-7): its own product page, created if absent.

test.beforeEach(async ({ request }) => {
  const res = await request.get("/api/modules/ecom/checkout");
  test.skip(res.status() === 404, "the `ecom` module is not installed on this instance — there is no shop here");
});

const SLUG = "e2e-buy-row-0517";
const SECTION_BLOCK = {
  type: "section",
  headline: { type: "h2", inlines: [{ text: "About the blend" }] },
  content: [{ type: "p", inlines: [{ text: "Made in small batches." }] }],
};

async function provision(request: APIRequestContext): Promise<void> {
  const found = await request.get(`/api/pages/shop/${SLUG}?preview=1`);
  let pageId: string;
  if (found.ok()) {
    pageId = (await found.json()).id as string;
  } else {
    const created = await request.post("/api/pages", {
      data: {
        slug: SLUG,
        title: "Buy Row Blend",
        html: "",
        js: "",
        scss: "",
        nav_area: "private",
        parent_slug: "shop",
        under_module_pillar: true, // a provisioning fixture is the module's back (see product-gallery.spec.ts)
      },
    });
    expect(created.ok(), `create failed (${created.status()}): ${await created.text()}`).toBeTruthy();
    pageId = (await created.json()).id as string;
  }
  const put = await request.put(`/api/pages/shop/${SLUG}`, {
    data: {
      title: "Buy Row Blend",
      html: "",
      js: "",
      scss: "",
      status: "published",
      content_mode: "blocks",
      blocks: [SECTION_BLOCK],
    },
  });
  expect(put.ok(), `page save failed (${put.status()}): ${await put.text()}`).toBeTruthy();
  const sellable = await request.put(`/api/modules/ecom/sellables/${pageId}`, {
    data: { sellable_kind: "physical_good", price_cents: 4400, currency: "USD", inventory_units: 5, gallery_name: null },
  });
  expect(sellable.ok(), `sellable save failed: ${await sellable.text()}`).toBeTruthy();
}

test.describe("BACKLOG-0517: the buy row reserves its real box", () => {
  test.beforeAll(async ({ request }) => {
    await provision(request);
  });

  for (const width of [320, 390, 1440]) {
    test(`nothing at or below the buy row shifts at ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.addInitScript(() => {
        const w = window as unknown as { __cls: number; __shifts: string[]; __below: string[] };
        w.__cls = 0;
        w.__shifts = [];
        w.__below = [];
        const BELOW = ".tlr-sellable, .tlr-sellable__rail, .tlr-section, .tlr-site-footer";
        new PerformanceObserver((list) => {
          for (const e of list.getEntries() as unknown as {
            value: number;
            hadRecentInput: boolean;
            sources?: { node: Node | null }[];
          }[]) {
            if (e.hadRecentInput) continue;
            w.__cls += e.value;
            const nodes = (e.sources ?? []).map((s) =>
              s.node instanceof Element ? `${s.node.nodeName}.${s.node.className}` : (s.node?.nodeName ?? "(gone)"),
            );
            w.__shifts.push(`${e.value.toFixed(4)} ${nodes.join(", ")}`);
            for (const src of e.sources ?? []) {
              const el = src.node instanceof Element ? src.node : (src.node?.parentElement ?? null);
              if (el?.closest(BELOW)) w.__below.push(`${el.nodeName}.${el.className}`);
            }
          }
        }).observe({ type: "layout-shift", buffered: true });
      });
      await page.goto(`/shop/${SLUG}`);
      // The reveal happened: the verbs are visible and the group is no longer hidden.
      const buy = page.locator("[data-tlr-controls] .tlr-sellable__cta").first();
      await expect(buy).toBeVisible();
      await expect(page.locator("[data-tlr-controls][hidden]")).toHaveCount(0);
      // Let any late shift land (two frames and a beat), then read.
      await page.evaluate(
        () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 300)))),
      );
      const { cls, shifts, below } = await page.evaluate(() => {
        const w = window as unknown as { __cls: number; __shifts: string[]; __below: string[] };
        return { cls: w.__cls, shifts: w.__shifts, below: w.__below };
      });
      expect(below, `shifted at or below the buy row at ${width} (page-wide CLS ${cls}: ${shifts.join(" | ")})`).toEqual([]);
    });
  }

  test("with JavaScript off, the controls stay out of the page and the price still shows", async ({ browser }) => {
    const ctx = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 320, height: 900 } });
    const page = await ctx.newPage();
    await page.goto(`/shop/${SLUG}`);
    await expect(page.locator(".tlr-sellable__price")).toBeVisible();
    // No dead button, and no blank band where it would be.
    const box = await page.locator("[data-tlr-controls]").evaluate((el) => {
      const kids = [...el.children].map((c) => c.getBoundingClientRect().height);
      return { display: getComputedStyle(el).display, tallest: Math.max(0, ...kids) };
    });
    expect(box.display).toBe("none");
    expect(box.tallest).toBe(0);
    await ctx.close();
  });
});
