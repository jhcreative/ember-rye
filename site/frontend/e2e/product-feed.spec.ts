/**
 * ECOM-FRESH-M10 — products in a post: the ecom module as a feed source.
 *
 * The instance-e2e half of AC-M10.05 (PP-14): a real browser, a real cart. Everything the
 * author would do through the workbench is done here through the same API the workbench
 * calls — a published physical good under `/shop`, a core tag on it, one site-level module
 * feed (`Ecommerce → By tag`), and a page carrying a Feed block bound to it by name — then
 * the page is rendered and the card's Add-to-cart control is clicked.
 *
 * Self-skips without the ecom module, like `commerce-checkout.spec.ts`: a module-less
 * instance has no `/api/modules/ecom/*`, and a skipped test on such a scaffold is the
 * honest result, not a green one (`reference_module_e2e_never_runs_in_ci`).
 *
 * Fixtures are provisioned idempotently and left in place (the checkout spec's posture),
 * under `nav_area: "private"` so nothing here reaches the site's navigation.
 */
import { expect, test, type APIRequestContext } from "@playwright/test";

import { expectOk } from "./expect-response";

test.use({ video: "on" });

test.beforeEach(async ({ request }) => {
  const res = await request.get("/api/modules/ecom/checkout");
  test.skip(
    res.status() === 404,
    "the `ecom` module is not installed on this instance — there is no shop here",
  );
});

const MUG_SLUG = "e2e-feed-mug";
const TAG_SLUG = "e2e-feed-tag";
const FEED_NAME = "e2e-feed-picks";
const HOST_SLUG = "e2e-feed-post";
const PRICE_CENTS = 1200;

async function provisionMug(request: APIRequestContext): Promise<string> {
  const found = await request.get(`/api/pages/shop/${MUG_SLUG}?preview=1`);
  let pageId: string | undefined = found.ok() ? ((await found.json()).id as string) : undefined;
  if (!pageId) {
    const created = await request.post("/api/pages", {
      data: {
        slug: MUG_SLUG,
        title: "E2E Feed Mug",
        html: "",
        js: "",
        scss: "",
        nav_area: "private",
        parent_slug: "shop",
        under_module_pillar: true,
      },
    });
    await expectOk(created, "could not create the feed fixture sellable page");
    pageId = (await created.json()).id as string;
  }
  const ext = await request.put(`/api/modules/ecom/sellables/${pageId}`, {
    data: {
      sellable_kind: "physical_good",
      brand: null,
      price_cents: PRICE_CENTS,
      currency: "USD",
      inventory_units: 5,
    },
  });
  await expectOk(ext, "could not write the sellable extension");
  // The tag must exist before a page PUT names it (UPM-02: an unknown slug 422s). Created
  // once; a rerun finds it in the list rather than colliding on the unique slug.
  const tags = await request.get("/api/tags");
  await expectOk(tags, "could not list tags");
  const haveTag = ((await tags.json()) as { slug: string }[]).some((t) => t.slug === TAG_SLUG);
  if (!haveTag) {
    const tag = await request.post("/api/tags", { data: { slug: TAG_SLUG, name: "E2E feed tag" } });
    await expectOk(tag, "could not create the feed fixture tag");
  }
  const published = await request.put(`/api/pages/shop/${MUG_SLUG}`, {
    data: {
      title: "E2E Feed Mug",
      html: "",
      js: "",
      scss: "",
      status: "published",
      tag_slugs: [TAG_SLUG],
    },
  });
  await expectOk(published, "could not publish + tag the feed fixture sellable");
  return pageId;
}

/** The author's Site → Feeds act, through the same endpoint the workbench autosaves to. */
async function provisionFeed(request: APIRequestContext): Promise<void> {
  const current = await request.get("/api/site-settings");
  await expectOk(current, "could not read the site registries");
  const feeds = (((await current.json()).feeds as Record<string, unknown>[]) ?? []).filter(
    (f) => f.name !== FEED_NAME,
  );
  feeds.push({
    name: FEED_NAME,
    title: "E2E picks",
    kind: "module",
    module_key: "ecom",
    feed_ref: "tagged",
    scope: `tag:${TAG_SLUG}`,
    count: 6,
  });
  const saved = await request.put("/api/site-settings", { data: { feeds } });
  await expectOk(saved, "could not register the module feed on the site");
}

async function provisionHostPage(request: APIRequestContext): Promise<void> {
  const found = await request.get(`/api/pages/${HOST_SLUG}?preview=1`);
  if (!found.ok()) {
    const created = await request.post("/api/pages", {
      data: {
        slug: HOST_SLUG,
        title: "E2E Feed Post",
        html: "",
        js: "",
        scss: "",
        nav_area: "private",
      },
    });
    await expectOk(created, "could not create the feed host page");
  }
  const body = await request.put(`/api/pages/${HOST_SLUG}`, {
    data: {
      title: "E2E Feed Post",
      html: "",
      js: "",
      scss: "",
      status: "published",
      content_mode: "blocks",
      blocks: [{ type: "media", feed_name: FEED_NAME, placement: "inline" }],
    },
  });
  await expectOk(body, "could not place the Feed block on the host page");
}

test("AC-M10.05: a Feed block bound to an ecom feed renders product cards, and Add to cart puts the item in the cart at the page's price", async ({
  page,
  request,
}) => {
  const mugId = await provisionMug(request);
  await provisionFeed(request);
  await provisionHostPage(request);

  await page.goto(`/${HOST_SLUG}`);
  const card = page.locator(".tlr-feed-product", { hasText: "E2E Feed Mug" });
  await expect(card).toBeVisible();

  // The SSR shape: cover + name in ONE link to the sellable page, price as text.
  const link = card.locator("a.tlr-feed-product-link");
  await expect(link).toHaveAttribute("href", `/shop/${MUG_SLUG}`);
  await expect(card.locator(".tlr-feed-product-price")).toHaveText("$12.00");
  // The fixture has no cover, so the card holds the no-cover box (the ALBUM-03 rule: never a
  // broken <img>) at the same size — a row of cards keeps one baseline either way.
  await expect(card.locator(".tlr-feed-img--product.tlr-feed-img-empty")).toBeVisible();

  // The cart contract: the buy group was emitted hidden and the module's enhancer revealed
  // it — a control the reader can see is one the cart can act on.
  const buy = card.locator("[data-tlr-line]");
  await expect(buy).toBeVisible();
  await expect(buy).toHaveAttribute("data-page-id", mugId);
  const add = card.getByRole("button", { name: "Add to cart" });
  await expect(add).toBeVisible();

  // The floor (PQ-25): the drawn control itself clears 24×24. The product card's button is
  // ruled at 40px — "a hair shorter than the 44px canon" (John, 2026-09-14, sellable.scss) —
  // so the whole target clears 40, not 44: the spec follows the ruling, not the older number.
  // Polled, not read once: the enhancer re-applies after core's container swap, and a
  // handle read between the reveal and the swap returns no box at all (the detached-handle
  // trap, `reference_e2e_cold_instance_is_the_real_gate`).
  await expect
    .poll(async () => (await add.boundingBox())?.height ?? 0, { timeout: 5000 })
    .toBeGreaterThanOrEqual(40);

  await add.click();
  await expect(page.getByRole("button", { name: /^Cart, 1 item$/ })).toBeVisible();
  // The line the cart holds is the sellable page's own price, not a card-side number.
  const stored = await page.evaluate(() => window.localStorage.getItem("tlr-cart:v1"));
  const lines = JSON.parse(stored ?? "[]") as { page_id: string; price_cents: number; qty: number }[];
  const line = lines.find((l) => l.page_id === mugId);
  expect(line).toBeDefined();
  expect(line?.price_cents).toBe(PRICE_CENTS);
  expect(line?.qty).toBe(1);
});
