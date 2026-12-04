import { expect, test, type APIRequestContext } from "@playwright/test";

// BACKLOG-0555 SH2: a sellable's lead Section can be headless.
//
// Ember & Rye's shirts opened their body with an h2 ("The shirt", "The print") that read as a second title under the
// product's h1 (Jony's sign-off). The headline is optional (ADR-0092), so the lead is a Section with a body and no h2:
// it publishes, renders no empty heading, and the product page keeps one title. Screenshots at 390 and 1440 go to the
// test's output for Jony's eye.
//
// A module spec: vendored only into an instance that installs ecom. Hermetic (PQ-7): its own product page, created if
// absent and re-put on every run.

const SLUG = "e2e-headless-lead-0555";
const WORDS = "Our flame mark sits small on the left chest, printed charcoal on the white shirt and bone on the black.";

async function provision(request: APIRequestContext): Promise<void> {
  const found = await request.get(`/api/pages/shop/${SLUG}?preview=1`);
  let pageId: string;
  if (found.ok()) {
    pageId = (await found.json()).id as string;
  } else {
    const created = await request.post("/api/pages", {
      data: {
        slug: SLUG,
        title: "Flame Mark Tee",
        html: "",
        js: "",
        scss: "",
        nav_area: "private",
        parent_slug: "shop",
        under_module_pillar: true,
      },
    });
    expect(created.ok(), `create failed (${created.status()}): ${await created.text()}`).toBeTruthy();
    pageId = (await created.json()).id as string;
  }
  const put = await request.put(`/api/pages/shop/${SLUG}`, {
    data: {
      title: "Flame Mark Tee",
      html: "",
      js: "",
      scss: "",
      status: "published",
      content_mode: "blocks",
      // The lead: a body and no headline.
      blocks: [{ type: "section", headline: { type: "h2", inlines: [] }, content: [{ type: "p", inlines: [{ text: WORDS }] }] }],
    },
  });
  expect(put.ok(), `a headless lead must publish (${put.status()}): ${await put.text()}`).toBeTruthy();
  const sellable = await request.put(`/api/modules/ecom/sellables/${pageId}`, {
    data: { sellable_kind: "physical_good", price_cents: 3200, currency: "USD", inventory_units: 5, gallery_name: null },
  });
  expect(sellable.ok(), `sellable save failed: ${await sellable.text()}`).toBeTruthy();
}

test.describe("BACKLOG-0555 SH2: a sellable's lead Section can be headless", () => {
  test.beforeAll(async ({ request }) => {
    await provision(request);
  });

  for (const width of [390, 1440]) {
    test(`the product page keeps one title, and the lead's words, at ${width}`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/shop/${SLUG}`);
      const lead = page.locator(".tlr-section--lead");
      await expect(lead).toContainText(WORDS.slice(0, 40));
      // No heading in the lead, empty or not, and no h2 anywhere above the reviews that says the name again.
      await expect(lead.locator("h2")).toHaveCount(0);
      await expect(page.locator("h1")).toHaveCount(1);
      await expect(page.locator("h1")).toContainText("Flame Mark Tee");
      await page.screenshot({ path: info.outputPath(`headless-lead-${width}.png`), fullPage: true });
    });
  }
});
