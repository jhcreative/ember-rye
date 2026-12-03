/**
 * ECOM-REV-01 — leave a review, end to end (AC-REV.01–.05, JS on AND off), plus the two
 * fold criteria that had unit tests and no browser: the authored pitch in the first screen
 * (v0.9.83 item 2 — it was ECOM-PDP-01's budgeted lead opening) and the phone order.
 *
 * ONE fixture, provisioned through the same API the workbench calls: a published physical
 * good under `/shop` with an authored pitch and a LONG lead section (which must now render
 * whole, below, once), a site-level static reviews feed with two imported records AND a declared
 * envelope (the 0173 case), placed inline on the sellable. Left in place, idempotent, under
 * `nav_area: "private"` — the product-feed spec's posture.
 *
 * The review flow is SERIAL by nature (submit → pending → approve → visible), so it is one
 * `describe.serial`. Each step retires a distinct risk; none repeats another's assertion.
 *
 * Self-skips without the ecom module (no `/api/modules/ecom/*` → no shop → no review target).
 */
import { devices, expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { expectOk } from "./expect-response";

test.use({ video: "on" });

test.beforeEach(async ({ request }) => {
  const res = await request.get("/api/modules/ecom/checkout");
  test.skip(res.status() === 404, "the `ecom` module is not installed on this instance");
});

// The sellable is PER RUN and torn down at the end, unlike the product-feed spec's fixture:
// the public write's 12-hour cap is per visitor per page (3), and a spec that submits twice
// from one address against one page cannot run a second time inside 12 hours on the same
// instance. Deleting the page cascades its submissions (the FK), so the cap goes with it.
// The site-level feed stays and is re-registered idempotently.
const OIL_SLUG = `e2e-review-oil-${Date.now().toString(36)}`;
const FEED_NAME = "e2e-reviews";
const PAGE_PATH = `/shop/${OIL_SLUG}`;

// The authored PITCH (v0.9.83 item 2) — the fold copy beside the cover, its own field.
const PITCH_TEXT = "The pitch, beside the picture: warmth for the end of the day.";
// The lead Section's opening. Long, so a body that used to be budgeted into the fold
// (ECOM-PDP-01) is visibly NOT any more: it renders whole, below the fold, once.
const LONG_OPENING =
  "A slow-steeped botanical oil for the evening, made in small batches from cold-pressed " +
  "seeds and a handful of resins we source from two growers we have visited. It sinks in " +
  "without a film and leaves the skin warm rather than shiny. We began making it for our " +
  "own household after years of bottles that promised everything and delivered a smell. " +
  "It does one thing: it makes the end of the day feel like the end of the day. Use a few " +
  "drops on the wrists and the back of the neck, or add a capful to a bath. Keep it out of " +
  "direct sun; the resins darken. Made by hand, bottled by hand, labelled by hand.";
const SECOND_PARAGRAPH =
  "The second paragraph of the lead section, which renders below the fold with the first.";

const IMPORTED = [
  { author_name: "Dana", rating: 5, text: "Great.", published_at: "2026-09-01T00:00:00Z" },
  { author_name: "Priya", rating: 4, text: "Good.", published_at: "2026-08-01T00:00:00Z" },
];
const ENVELOPE = {
  source: "first_party",
  business_name: "E2E Oils",
  rating_summary: { average: 4.5, total_count: 2 },
};

async function provisionFeed(request: APIRequestContext): Promise<void> {
  const current = await request.get("/api/site-settings");
  await expectOk(current, "could not read the site registries");
  const feeds = (((await current.json()).feeds as Record<string, unknown>[]) ?? []).filter(
    (f) => f.name !== FEED_NAME,
  );
  feeds.push({
    name: FEED_NAME,
    title: "What customers say",
    kind: "static",
    feed_type: "reviews",
    count: 6,
    records: IMPORTED,
    meta: ENVELOPE,
  });
  await expectOk(
    await request.put("/api/site-settings", { data: { feeds } }),
    "could not register the reviews feed on the site",
  );
}

async function provisionOil(request: APIRequestContext): Promise<string> {
  const found = await request.get(`/api/pages/shop/${OIL_SLUG}?preview=1`);
  let pageId: string | undefined = found.ok() ? ((await found.json()).id as string) : undefined;
  if (!pageId) {
    const created = await request.post("/api/pages", {
      data: {
        slug: OIL_SLUG,
        title: "E2E Review Oil",
        html: "",
        js: "",
        scss: "",
        nav_area: "private",
        parent_slug: "shop",
        under_module_pillar: true,
      },
    });
    await expectOk(created, "could not create the review fixture sellable page");
    pageId = (await created.json()).id as string;
  }
  await expectOk(
    await request.put(`/api/modules/ecom/sellables/${pageId}`, {
      data: {
        sellable_kind: "physical_good",
        brand: null,
        price_cents: 3400,
        currency: "USD",
        inventory_units: 9,
      },
    }),
    "could not write the sellable extension",
  );
  // The PITCH — the author's own fold copy (v0.9.83 item 2), on its own endpoint. The lead
  // Section below is no longer split into the fold; it renders whole, below, like the rest.
  await expectOk(
    await request.put(`/api/modules/ecom/sellables/${pageId}/fold`, {
      data: { pitch: [{ type: "p", inlines: [{ type: "text", text: PITCH_TEXT }] }], gallery_name: null },
    }),
    "could not write the pitch",
  );
  await expectOk(
    await request.put(`/api/pages/shop/${OIL_SLUG}`, {
      data: {
        title: "E2E Review Oil",
        subtitle: "Evening botanical oil",
        html: "",
        js: "",
        scss: "",
        status: "published",
        content_mode: "blocks",
        blocks: [
          {
            type: "section",
            keep_narrow: false,
            headline: { type: "h2", inlines: [{ text: "About this oil" }] },
            content: [
              { type: "p", inlines: [{ type: "text", text: LONG_OPENING }] },
              { type: "p", inlines: [{ type: "text", text: SECOND_PARAGRAPH }] },
            ],
          },
          { type: "media", feed_name: FEED_NAME, placement: "inline" },
        ],
      },
    }),
    "could not publish the review fixture sellable",
  );
  return pageId;
}

/** The per-run sellable goes; its submissions cascade with it. */
async function teardownOil(request: APIRequestContext): Promise<void> {
  const res = await request.delete(`/api/pages/shop/${OIL_SLUG}`);
  if (res.status() !== 204 && res.status() !== 404) {
    await expectOk(res, "could not delete the per-run sellable");
  }
}

const productJsonLd = async (page: Page) =>
  page.evaluate(() => {
    for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
      const d = JSON.parse(s.textContent ?? "{}");
      if (d["@type"] === "Product") return d;
    }
    return null;
  });

test.describe.serial("ECOM-REV-01 — a visitor's review, from the form to the feed", () => {
  const AUTHOR = `E2E Sam ${Date.now() % 100000}`;
  const TEXT = "Slept through the night for the first time in a year. Ten out of ten.";

  test.beforeAll(async ({ request }) => {
    await provisionFeed(request);
    await provisionOil(request);
  });
  test.afterAll(async ({ request }) => {
    await teardownOil(request);
  });

  test("AC-REV.01/.02 (JS): the anchored section carries ONE 'Add your review' link, and it opens the panel with the form", async ({
    page,
  }) => {
    await page.goto(PAGE_PATH);
    const link = page.locator("a.tlr-reviews-add");
    await expect(link).toHaveCount(1);
    await expect(link).toHaveText("Add your review");
    // The link sits in the anchored section's header, beside the feed's title.
    await expect(page.locator("section#reviews .tlr-reviews-head .tlr-gallery-title")).toHaveText(
      "What customers say",
    );
    await link.click();
    const dialog = page.locator("dialog:not(#tlr-nav-panel)");
    await expect(dialog).toBeVisible();
    await expect(dialog.locator("form[data-tlr-review-form]")).toBeVisible();
    await expect(dialog.locator("input[name=rating]")).toHaveCount(5);
    await expect(dialog.locator("textarea[name=text]")).toHaveAttribute("maxlength", "600");
  });

  test("AC-REV.03 (JS): no star → the browser refuses the submit and nothing is sent; then a valid review is accepted and the panel says it is waiting to be read", async ({
    page,
    request,
  }) => {
    await page.goto(PAGE_PATH);
    await page.locator("a.tlr-reviews-add").click();
    const form = page.locator("dialog:not(#tlr-nav-panel) form[data-tlr-review-form]");
    await expect(form).toBeVisible();
    let posts = 0;
    page.on("request", (r) => {
      if (r.method() === "POST" && r.url().endsWith("/api/feeds/reviews")) posts += 1;
    });
    await form.locator("input[name=author_name]").fill(AUTHOR);
    await form.locator("textarea[name=text]").fill(TEXT);
    await form.locator("button[type=submit]").click();
    // The required radio group blocks the native submit; the enhancer defers to it.
    await expect(form).toBeVisible();
    expect(posts).toBe(0);
    // Now the star: the label is the control; the fill follows.
    await form.locator("label.tlr-review-form-star").nth(4).click();
    await expect(form.locator("input[name=rating]:checked")).toHaveValue("5");
    await expect(form.locator("[data-tlr-review-count]")).toHaveText(String(TEXT.length));
    await form.locator("button[type=submit]").click();
    await expect(page.locator("dialog:not(#tlr-nav-panel) .tlr-review-form-sent")).toHaveText(
      "Thanks — your review is waiting to be read.",
    );
    expect(posts).toBe(1);
    // AC-REV.04: pending, and invisible — the page still shows the two imported cards.
    await page.reload();
    await expect(page.locator("section#reviews .tlr-review-card")).toHaveCount(2);
    const list = await request.get("/api/feeds/reviews/submissions", {
      params: { feed_name: FEED_NAME },
    });
    await expectOk(list, "could not list the queue");
    const items = (await list.json()).items as { author_name: string; status: string }[];
    expect(items.filter((i) => i.author_name === AUTHOR).map((i) => i.status)).toEqual(["pending"]);
  });

  test("AC-REV.02 (no JS): the same form is inline on the page, and a plain POST lands back on the page with the thank-you", async ({
    browser,
  }) => {
    const ctx = await browser.newContext({ javaScriptEnabled: false });
    const page = await ctx.newPage();
    await page.goto(PAGE_PATH);
    // No panel without the enhancer: the mount is a div holding the form, right after the section.
    await expect(page.locator("dialog:not(#tlr-nav-panel)")).toHaveCount(0);
    const form = page.locator("form[data-tlr-review-form]");
    await expect(form).toHaveCount(1);
    await form.locator("input[name=author_name]").fill(`${AUTHOR} (no JS)`);
    await form.locator("label.tlr-review-form-star").nth(3).click();
    await form.locator("textarea[name=text]").fill(TEXT);
    await form.locator("button[type=submit]").click();
    await expect(page).toHaveURL(new RegExp(`${PAGE_PATH}\\?review=sent#review-form$`));
    await expect(page.locator(".tlr-review-form-sent")).toHaveText(
      "Thanks — your review is waiting to be read.",
    );
    await expect(page.locator("form[data-tlr-review-form]")).toHaveCount(0);
    await ctx.close();
  });

  test("AC-REV.05: approving in the workbench's endpoint puts the record at the head of the feed — the section, the band's count and the Product's JSON-LD move together, and the envelope survives", async ({
    page,
    request,
  }) => {
    const list = await request.get("/api/feeds/reviews/submissions", {
      params: { feed_name: FEED_NAME, status: "pending" },
    });
    const items = (await list.json()).items as { id: string; author_name: string }[];
    const mine = items.find((i) => i.author_name === AUTHOR);
    expect(mine, "the JS submission should be pending").toBeTruthy();
    const noJs = items.find((i) => i.author_name === `${AUTHOR} (no JS)`);
    expect(noJs, "the no-JS submission should be pending").toBeTruthy();

    const decided = await request.post(`/api/feeds/reviews/submissions/${mine!.id}`, {
      data: { decision: "approve" },
    });
    await expectOk(decided, "could not approve");
    const out = (await decided.json()) as {
      submission: { status: string };
      feed: { records: { author_name: string; source?: string }[]; meta: typeof ENVELOPE };
    };
    expect(out.submission.status).toBe("approved");
    expect(out.feed.records[0]).toMatchObject({ author_name: AUTHOR, source: "on-site" });
    // 0173's promise + the fold: the envelope is intact and the declared summary moved.
    expect(out.feed.meta.business_name).toBe("E2E Oils");
    expect(out.feed.meta.rating_summary).toEqual({ average: 4.67, total_count: 3 });

    // Reject the no-JS one with a reason: kept, nothing public (AC-REV.06's browser half).
    await expectOk(
      await request.post(`/api/feeds/reviews/submissions/${noJs!.id}`, {
        data: { decision: "reject", note: "e2e: the no-JS duplicate" },
      }),
      "could not reject",
    );

    await page.goto(PAGE_PATH);
    const cards = page.locator("section#reviews .tlr-review-card");
    await expect(cards).toHaveCount(3);
    await expect(cards.first()).toContainText(AUTHOR);
    await expect(page.locator(".tlr-sellable__rating-link .tlr-feed-product-rating-count")).toHaveText(
      "3 reviews",
    );
    const product = await productJsonLd(page);
    expect(product.aggregateRating).toMatchObject({ ratingValue: 4.67, reviewCount: 3 });
    expect((product.review as { author: { name: string } }[]).map((r) => r.author.name)).toContain(
      AUTHOR,
    );
    // No standalone Review nodes on a review target — they are nested under the Product.
    const standalone = await page.evaluate(
      () =>
        [...document.querySelectorAll('script[type="application/ld+json"]')].filter(
          (s) => JSON.parse(s.textContent ?? "{}")["@type"] === "Review",
        ).length,
    );
    expect(standalone).toBe(0);
  });
});

// ── BACKLOG-0185 — the orphan: an on-site record whose submission row is gone ──────────────
//
// rsb-987, 2026-09-21: the submissions table did not travel through four rebuilds, so an
// approved review was public, counted in the summary and unlisted in the workbench — and
// the dataset DELETE 500'd on it. This is the owner's path: she sees it, she removes it.
test.describe.serial("BACKLOG-0185 — an on-site review with no submission row", () => {
  const ORPHAN_ID = "9f1c2e4a-0185-4000-8000-0185018501850";
  // Longer than the card's TRUNCATE_CHARS (280) so the tab's excerpt + `more` render (0187).
  const ORPHAN_TEXT =
    "Almost perfect in every way ;) (e2e orphan). " +
    "I have tried a great many of these over the years and most of them promise the moon and " +
    "deliver a smell; this one does one thing and does it properly, which is all I ever wanted. " +
    "The bottle is heavy, the dropper does not leak, and the scent is gone by morning. " +
    "I would buy it again, and I have.";

  test.beforeAll(async ({ request }) => {
    await provisionFeed(request);
    await provisionOil(request);
    // The record exactly as approval writes it — and no submission row behind it.
    const current = await request.get("/api/site-settings");
    await expectOk(current, "could not read the site registries");
    const feeds = ((await current.json()).feeds as Record<string, unknown>[]).map((f) =>
      f.name === FEED_NAME
        ? {
            ...f,
            records: [
              {
                id: ORPHAN_ID,
                author_name: "Orphan Reviewer",
                rating: 4,
                text: ORPHAN_TEXT,
                published_at: "2026-09-18T00:00:00Z",
                source_url: null,
                image_url: null,
                source: "on-site",
              },
              ...IMPORTED,
            ],
            meta: { ...ENVELOPE, rating_summary: { average: 4.33, total_count: 3 } },
          }
        : f,
    );
    await expectOk(await request.put("/api/site-settings", { data: { feeds } }), "could not plant the orphan");
  });
  test.afterAll(async ({ request }) => {
    await teardownOil(request);
  });

  // BACKLOG-0186 — the column filter is OUR Select (cell variant), not the browser's.
  // Runs here because the Reviews table is the one table that declares select filters
  // today (Stars, Status), and this block already provisions three rows to filter.
  for (const size of [
    { name: "1440", width: 1440, height: 900 },
    { name: "390", width: 390, height: 844 },
  ]) {
    test(`AC-0186.1–.4 (${size.name}): the Status filter opens our portaled list with counts, marks the header, and Any clears`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: size.width, height: size.height });
      await page.goto(`/workbench/${OIL_SLUG}/reviews`);
      const table = page.getByRole("table");
      await expect(table).toBeVisible();
      // No browser <select> anywhere in the table (AC-.1).
      expect(await table.locator("select").count()).toBe(0);

      await page.getByRole("button", { name: /^Filter columns/ }).click();
      const status = page.getByRole("combobox", { name: "Filter by Status" });
      await expect(status).toBeVisible();
      await status.click();
      const listbox = page.getByRole("listbox");
      await expect(listbox).toBeVisible();
      // Portaled to <body> and inside the viewport at both sizes (AC-.2).
      expect(await listbox.evaluate((el) => el.parentElement === document.body)).toBe(true);
      const box = (await listbox.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(size.width);
      expect(box.y + box.height).toBeLessThanOrEqual(size.height);
      // "Any" first; each value with its count in the current set (AC-.3).
      const options = listbox.getByRole("option");
      await expect(options.first()).toHaveText("Any");
      const imported = options.filter({ hasText: "Imported" });
      await expect(imported).toContainText("2");
      await expect(options.filter({ hasText: "no submission" })).toContainText("1");

      // Keyboard (AC-.1): the list is Any · Approved · no submission · Imported (rows are
      // newest first and the orphan is newest), so Down, Down, Enter picks "Imported"; the
      // current choice carries the check; the header carries the mark with the row closed (AC-.4).
      await status.press("ArrowDown");
      await status.press("ArrowDown");
      await status.press("Enter");
      await expect(status).toHaveValue("Imported");
      await expect(page.getByRole("row").filter({ hasText: "Orphan Reviewer" })).toHaveCount(0);
      await page.getByRole("button", { name: /^Filter columns/ }).click();
      await expect(page.getByRole("columnheader", { name: /Status/ })).toContainText("Imported");
      await page.getByRole("button", { name: /^Filter columns/ }).click();
      await status.click();
      await expect(page.getByRole("option", { name: /^Imported/ })).toHaveAttribute("aria-selected", "true");
      // "Any" clears — the mark goes with it.
      await page.getByRole("option", { name: "Any" }).click();
      await expect(page.getByRole("row").filter({ hasText: "Orphan Reviewer" })).toHaveCount(1);
      await expect(page.getByRole("columnheader", { name: /Status/ })).not.toContainText("Imported");
    });
  }

  // BACKLOG-0187 — read a review in the workbench the way a visitor reads it on the page.
  test("AC-0187.1–.3: a long review is an excerpt + inline `more` that opens the panel; a short one is whole; there is no Read button; rows stay one line", async ({
    page,
  }) => {
    await page.goto(`/workbench/${OIL_SLUG}/reviews`);
    const table = page.getByRole("table");
    await expect(table).toBeVisible();
    // The Read button is gone — one way in (AC-.3).
    expect(await table.getByRole("button", { name: /^Read$/ }).count()).toBe(0);

    const long = page.getByRole("row").filter({ hasText: "Orphan Reviewer" });
    const more = long.getByRole("button", { name: "Read the full review by Orphan Reviewer" });
    // The visible word is the card's; the accessible name is the hidden text.
    await expect(more.locator('[aria-hidden="true"]')).toHaveText("more");
    // The cell holds the excerpt, not the whole text (AC-.1).
    await expect(long).not.toContainText("I would buy it again");
    // A short review shows whole, no link (AC-.1).
    const short = page.getByRole("row").filter({ hasText: "Dana" });
    await expect(short).toContainText("Great.");
    expect(await short.getByRole("button", { name: /Read the full review/ }).count()).toBe(0);
    // One line: the long row is no taller than the short one (AC-.3).
    const [tall, base] = await Promise.all([long.boundingBox(), short.boundingBox()]);
    expect(Math.abs(tall!.height - base!.height)).toBeLessThanOrEqual(1);

    // `more` opens the panel with the author, the full text; Esc closes; focus returns (AC-.2).
    await more.click();
    const dialog = page.getByRole("dialog", { name: "Review by Orphan Reviewer" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("I would buy it again, and I have.");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(more).toBeFocused();
  });

  test("AC-0185.1/.2: the Reviews tab lists the orphan as 'no submission', and Delete removes it — the page and the summary move by exactly that rating", async ({
    page,
    request,
  }) => {
    // Public: counted and rendered, before anyone clicks.
    await page.goto(PAGE_PATH);
    await expect(page.locator("section#reviews .tlr-review-card")).toHaveCount(3);
    await expect(page.locator(".tlr-sellable__rating-link .tlr-feed-product-rating-count")).toHaveText("3 reviews");

    // The tab lists it — from the feed side, labelled.
    await page.goto(`/workbench/${OIL_SLUG}/reviews`);
    const row = page.getByRole("row").filter({ hasText: "Orphan Reviewer" });
    await expect(row).toBeVisible();
    await expect(row).toContainText("Approved · no submission");
    const dataset = await request.get(`/api/feeds/reviews/dataset?page_id=${(await (await request.get(`/api/pages/shop/${OIL_SLUG}?preview=1`)).json()).id}`);
    const listed = ((await dataset.json()).items as { id: string; kind: string; submission_missing: boolean }[]).find((i) => i.id === ORPHAN_ID);
    expect(listed).toMatchObject({ kind: "on-site", submission_missing: true });

    // Delete, through the workbench — the 500 of 2026-09-21 is a 204 now.
    await row.getByRole("button", { name: "Delete the review by Orphan Reviewer" }).click();
    await page.getByRole("button", { name: /^Delete$/ }).click();
    await expect(page.getByRole("row").filter({ hasText: "Orphan Reviewer" })).toHaveCount(0);

    await page.goto(PAGE_PATH);
    await expect(page.locator("section#reviews .tlr-review-card")).toHaveCount(2);
    await expect(page.locator(".tlr-sellable__rating-link .tlr-feed-product-rating-count")).toHaveText("2 reviews");
    const product = await productJsonLd(page);
    // (4.33·3 − 4)/2 = 4.5 — back to the two imported.
    expect(product.aggregateRating).toMatchObject({ ratingValue: 4.5, reviewCount: 2 });
  });
});

test.describe("ECOM-PDP-01 — the product page's first screen", () => {
  test.beforeAll(async ({ request }) => {
    await provisionFeed(request);
    await provisionOil(request);
  });
  test.afterAll(async ({ request }) => {
    await teardownOil(request);
  });

  test("AC-.01 (desktop, 1280×800): h1, band, cover, the pitch and the buy row are in the first screen; the lead Section renders whole, below, once", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(PAGE_PATH);
    const inView = async (sel: string) =>
      page.locator(sel).first().evaluate((el) => {
        const r = el.getBoundingClientRect();
        return r.top >= 0 && r.top < window.innerHeight;
      });
    expect(await inView("h1")).toBe(true);
    // The media column — a cover photo when the page has one, the typographic name-cover
    // (ECOM-GAL-01) when it does not; the fixture has none, and the fold rule is the same.
    expect(await inView(".tlr-sellable__media")).toBe(true);
    expect(await inView(".tlr-sellable__pitch")).toBe(true);
    expect(await inView(".tlr-sellable__buy")).toBe(true);
    // The pitch is the authored field, whole; no budget, no disclosure.
    await expect(page.locator(".tlr-sellable__pitch")).toContainText(PITCH_TEXT);
    await expect(page.locator(".tlr-sellable__more")).toHaveCount(0);
    await expect(page.locator(".tlr-sellable__pitch-extra")).toHaveCount(0);
    // The lead Section is NOT in the fold and IS below it — once.
    await expect(page.locator(".tlr-sellable__pitch")).not.toContainText(LONG_OPENING.slice(0, 40));
    const lead = page.locator("section", { hasText: LONG_OPENING.slice(0, 40) });
    await expect(lead).toHaveCount(1);
    await expect(lead).toContainText(SECOND_PARAGRAPH);
    const offerBottom = await page
      .locator(".tlr-sellable__offer")
      .evaluate((el) => el.getBoundingClientRect().bottom + window.scrollY);
    const leadTop = await lead.evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
    expect(leadTop).toBeGreaterThanOrEqual(offerBottom);
  });

  test("AC-.02 (phone): one column — h1 + subtitle first, then the media column, then the pitch, then the buy row", async ({
    browser,
  }) => {
    const ctx = await browser.newContext({ ...devices["Pixel 7"] });
    const page = await ctx.newPage();
    await page.goto(PAGE_PATH);
    const top = (sel: string) =>
      page.locator(sel).first().evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
    const h1 = await top("h1");
    const cover = await top(".tlr-sellable__media");
    const pitch = await top(".tlr-sellable__pitch");
    const buy = await top(".tlr-sellable__buy");
    expect(h1).toBeLessThan(cover);
    expect(cover).toBeLessThan(pitch);
    expect(pitch).toBeLessThan(buy);
    await expect(page.locator(".tlr-sellable__pitch")).toContainText(PITCH_TEXT);
    await ctx.close();
  });

  test("AC-.03: the reviews section renders once — one #reviews, one link, one form mount", async ({
    page,
  }) => {
    await page.goto(PAGE_PATH);
    await expect(page.locator("#reviews")).toHaveCount(1);
    await expect(page.locator("a.tlr-reviews-add")).toHaveCount(1);
    await expect(page.locator('[data-tlr-primitive="side-panel"][data-tlr-id="review-form"]')).toHaveCount(1);
  });
});
