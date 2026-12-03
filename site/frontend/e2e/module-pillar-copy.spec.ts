import { expect, test, type APIRequestContext } from "@playwright/test";
import { expectOk } from "./expect-response";

// MOD-09 — a module pillar renders the copy its author wrote, above the module's index.
//
// WHY A BROWSER TEST AND NOT ONLY A UNIT ONE (PP-14). The unit rows in
// `render-page.server.test.ts` prove the SERVER assembles a body for a module page. They
// cannot prove the route renders it: the defect lived in exactly that gap — the write path
// worked perfectly, the assembler was never called, and the route had no slot for a body at
// all. A test that stops at the render function would have gone green against a page that
// still showed nothing. This one reads the PUBLIC page.
//
// It was reported three times in five days in carry-forward notes before anyone filed it,
// which is what an unasserted defect looks like.
//
// `video: "on"` for the screencast (BP-5), and for that alone — see the note in
// `playwright.config.ts`. It briefly mattered for ORDERING, because a spec's `use` options
// decided which worker group ran first and therefore whether the session-destroying specs
// went before everything else; BACKLOG-0020 replaced that with a declared project order.
test.use({ video: "on" });

// The pillar under test is the ecom module's. CI's scaffold-e2e builds a module-less
// brochure instance where `/shop` does not exist, so this cannot pass there and must not
// pretend to. Same probe the other module specs use: the public checkout route answers 405
// where `ecom` is installed and 404 where it is not — no auth, no side effects, so a dead
// admin session can never masquerade as "module absent".
test.beforeEach(async ({ request }) => {
  const res = await request.get("/api/modules/ecom/checkout");
  test.skip(
    res.status() === 404,
    "the `ecom` module is not installed on this instance — there is no shop pillar here",
  );
});

const COPY = "Everything here is made by hand in the studio.";
const HEADING = "About the shop";
const ITEM_SLUG = "e2e-pillar-copy-item";

/**
 * One published sellable, so the storefront index has a row to be ABOVE.
 *
 * Provisioned HERE rather than relied on from another spec. A cold scaffold has no
 * catalogue and CI only ever builds cold ones — and a spec that quietly needs another
 * spec's output is the exact defect BACKLOG-0021 documents: it fails naming the wrong
 * subsystem, on a run where nothing it tests is broken (PQ-7).
 */
async function provisionOneItem(request: APIRequestContext): Promise<void> {
  const found = await request.get(`/api/pages/shop/${ITEM_SLUG}?preview=1`);
  let pageId: string;
  if (found.ok()) {
    pageId = (await found.json()).id as string;
  } else {
    // `under_module_pillar` is the deliberate acknowledgement the core page API requires
    // before it will parent a page to a module pillar.
    const created = await request.post("/api/pages", {
      data: {
        slug: ITEM_SLUG,
        title: "Pillar Copy Item",
        html: "",
        js: "",
        scss: "",
        nav_area: "private",
        parent_slug: "shop",
        under_module_pillar: true,
      },
    });
    expect(created.ok(), `item create failed (${created.status()}): ${await created.text()}`).toBeTruthy();
    pageId = (await created.json()).id as string;
  }
  const ext = await request.put(`/api/modules/ecom/sellables/${pageId}`, {
    data: {
      sellable_kind: "physical_good",
      brand: null,
      price_cents: 1500,
      currency: "USD",
      inventory_units: 2,
      gallery_name: null,
    },
  });
  expect(ext.ok(), `sellable save failed: ${await ext.text()}`).toBeTruthy();
  // A page is a DRAFT until this lands — the index is published-only, so skipping this is
  // how a spec passes warm and 404s cold.
  const published = await request.put(`/api/pages/shop/${ITEM_SLUG}`, {
    data: { title: "Pillar Copy Item", html: "", js: "", scss: "", status: "published" },
  });
  await expectOk(published, "could not publish the module-pillar fixture");
}

/** Author a Section on the /shop pillar, exactly as the editor's Content tab does. */
async function writeShopIntro(request: APIRequestContext, blocks: unknown[]): Promise<void> {
  const res = await request.put("/api/pages/shop", {
    data: {
      title: "Shop",
      html: "",
      js: "",
      scss: "",
      status: "published",
      content_mode: "blocks",
      blocks,
    },
  });
  expect(res.ok(), `could not author the shop pillar (${res.status()}): ${await res.text()}`).toBeTruthy();
}

test.describe("MOD-09 a module pillar shows its authored copy", () => {
  test.afterAll(async ({ request }) => {
    // Leave the pillar as it was found. This page is shared with every other spec that
    // visits /shop, and a test that permanently rewrites a shared page is how the next
    // suite inherits a state nobody chose (PQ-7).
    await writeShopIntro(request, []);
  });

  test("authored copy on /shop is rendered on the public page, above the index", async ({
    page,
  }) => {
    await writeShopIntro(page.request, [
      {
        type: "section",
        headline: { type: "h2", inlines: [{ text: HEADING }] },
        content: [{ type: "p", inlines: [{ text: COPY }] }],
      },
    ]);

    await provisionOneItem(page.request);
    await page.goto("/shop");

    // The defect, stated: this text was stored and reported as saved, and rendered nowhere.
    await expect(page.getByText(COPY)).toBeVisible();

    // ABOVE the index, not merely present — the copy introduces the storefront.
    //
    // DOM ORDER, not geometry. `boundingBox()` on a handle taken before hydration returns
    // null once React swaps the container's children out from under it — the copy is on the
    // page and the measurement still fails, which reads as "the fix does not work" and is
    // not what happened. Comparing document position resolves both nodes inside one
    // evaluate, after the swap, so there is no handle to go stale.
    //
    // WHITESPACE AS THE READER SEES IT. Since 0512 (no runts, PQ-5e) the renderer ties a block's
    // last words with no-break spaces: this paragraph reaches the DOM as "in the studio.".
    // `getByText` above already treats U+00A0 as a space; the raw `textContent` compare did not,
    // and reported "copy-missing" for copy that was on the page. Every whitespace run is folded to
    // one space here (`\s` covers U+00A0), so the match is the same words in the same `<p>`.
    const order = await page.evaluate((copy) => {
      const found = [...document.querySelectorAll("p")].find((el) =>
        (el.textContent ?? "").replace(/\s+/g, " ").includes(copy),
      );
      const firstRow = document.querySelector("main ul li");
      if (!found) return "copy-missing";
      if (!firstRow) return "index-missing";
      // Node.DOCUMENT_POSITION_FOLLOWING === 4: the row comes AFTER the copy.
      return (found.compareDocumentPosition(firstRow) & 4) !== 0 ? "copy-first" : "index-first";
    }, COPY);
    // The precondition, asserted as a precondition: a shop with nothing listed renders no
    // index rows, and "above an index that is not there" is not a result. `provisionOneItem`
    // above is what makes this hold — if it ever stops holding, say so rather than passing.
    expect(order, "the authored copy did not render at all").not.toBe("copy-missing");
    expect(order, "no storefront index rows rendered — nothing to be above").not.toBe("index-missing");
    expect(order).toBe("copy-first");

    // Exactly ONE `[data-page]` anchor even with a body present — the module surface is
    // rendered INSIDE PageBody's wrapper, not beside it. Two elements carrying the same
    // anchor silently capture the author's IIFE root and the slider enhancer, both of which
    // resolve the FIRST match in document order (lib/scope).
    await expect(page.locator("[data-page='shop']")).toHaveCount(1);
  });

  test("the module's own index still renders, and is not duplicated by core", async ({ page }) => {
    await writeShopIntro(page.request, [
      {
        type: "section",
        headline: { type: "h2", inlines: [{ text: HEADING }] },
        content: [{ type: "p", inlines: [{ text: COPY }] }],
      },
    ]);
    await provisionOneItem(page.request);
    await page.goto("/shop");

    // AC-MOD09.06 — core's pillar child-list splice stays OFF. A module page's children are
    // the module's items, which the module renders; a core list would show each one twice.
    // Compared by DESTINATION, not by link text: a card's "Choose options" verb is the same
    // words on every variant sellable, so once two of them exist on the pillar (2026-09-20,
    // the variants-editor spec's pendant beside the checkout spec's tee) a text set under-
    // counts and reports a duplicate that is not one. What "twice" would mean is the same
    // ITEM linked from two cards — the same href.
    const cards = page.locator("main ul li");
    const count = await cards.count();
    expect(count).toBeGreaterThan(0);
    const firstHrefs = await cards.evaluateAll((lis) =>
      lis.map((li) => li.querySelector("a")?.getAttribute("href") ?? ""),
    );
    expect(new Set(firstHrefs).size).toBe(count);
  });

  test("a pillar with nothing authored renders no empty body wrapper", async ({ page }) => {
    // The regression guard for every existing instance: the overwhelmingly common state is a
    // pillar with no copy, and it must render exactly what it rendered before this story.
    await writeShopIntro(page.request, []);
    await page.goto("/shop");

    await expect(page.getByText(COPY)).toHaveCount(0);
    // Exactly ONE `[data-page]` anchor. Two would silently capture the author's IIFE root and
    // the slider enhancer, which both resolve the FIRST match in document order (lib/scope).
    await expect(page.locator("[data-page='shop']")).toHaveCount(1);
  });

  // BACKLOG-0175 — the structured data reaches the HTML on BOTH branches of the mount.
  //
  // With nothing authored, the mount took a bare branch that rendered the module and dropped
  // every JSON-LD node the loader had built — the WebPage, the page's own entity, and the
  // ItemList 0128 added. /shop on the rockstarblends rebuild said only `Organization`, while
  // the unit test on renderPage() was green: it measured the loader's array, not the page.
  // Asserted at the HTML, on both branches, so the two can never diverge again.
  const AUTHORED = [
    {
      type: "section",
      headline: { type: "h2", inlines: [{ text: HEADING }] },
      content: [{ type: "p", inlines: [{ text: COPY }] }],
    },
  ];
  for (const [label, copy] of [
    ["with authored copy", AUTHORED],
    ["with nothing authored", []],
  ] as const) {
    test(`the shop index's ItemList reaches the HTML ${label}`, async ({ page }) => {
      await writeShopIntro(page.request, [...copy]);
      await provisionOneItem(page.request);
      await page.goto("/shop");
      const docs = await page
        .locator('script[type="application/ld+json"]')
        .evaluateAll((els) => els.map((el) => JSON.parse(el.textContent ?? "null")));
      // BACKLOG-0500: the mount's list is the mainEntity of its CollectionPage.
      const list = docs
        .map((d) => (d && d["@type"] === "CollectionPage" ? d.mainEntity : d))
        .find((d) => d && d["@type"] === "ItemList");
      expect(list, "no ItemList node in the rendered HTML").toBeTruthy();
      // The seeded sellable is a published child of /shop, so it is in the list, by its URL.
      const urls = list.itemListElement.map((i: { url: string }) => i.url);
      expect(urls.some((u: string) => u.endsWith(`/shop/${ITEM_SLUG}`))).toBe(true);
      // The M10 ruling: no Offer, no price on the index.
      expect(JSON.stringify(list)).not.toMatch(/"@type":"Offer"|price/);
    });
  }
});
