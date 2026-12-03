import { expect, test, type APIRequestContext } from "@playwright/test";
import { expectOk } from "./expect-response";
import { solidPng } from "./png";

// ECOM-GAL-01 — the product gallery is the author's EXPLICIT choice, made in Commerce.
//
// What this file exists to catch, and why a unit test cannot (PP-14): the defect it replaces
// was a RENDER-TIME inference spread across three files. The fold took the page's first
// gallery binding that the author had NOT placed as a block, in blocks mode, with at least
// one item. Every one of those clauses passed its own unit test. What nobody could see
// without a browser is that they combine into a rule an author cannot predict — and that the
// most explicit action available (placing the gallery in the body) SILENTLY REMOVED it from
// the fold. The system accepted the action, reported success, and rendered the opposite of
// the intent, on the revenue surface of a paid product (PQ-5).
//
// So the assertions below are deliberately about the WHOLE round trip: choose in Commerce →
// see it above the fold → change the body → it is still there.
//
// `video: "on"` for the screencast (BP-5), and for that alone. It USED to be load-bearing for
// a reason nothing stated: Playwright partitions tests into worker groups by their `use`
// options, so a spec without this line joined the group holding `login`/`sliding-session` —
// which destroy the shared admin session on purpose — and could flip which group ran first.
// BACKLOG-0020 disarmed that: those two now have their own project, ordered by `dependencies`.
// A new spec declares `video` on its merits.
test.use({ video: "on" });

// This file describes a MODULE surface. CI's scaffold-e2e builds a module-less brochure
// instance where /shop does not exist, so these tests cannot pass there — and must not
// pretend to. Same probe `commerce-checkout` uses: the public checkout route answers 405
// (exists, wrong method) where `ecom` is installed and 404 where it is not. No auth and no
// side effects, so a dead admin session can never masquerade as "module absent".
test.beforeEach(async ({ request }) => {
  const res = await request.get("/api/modules/ecom/checkout");
  test.skip(
    res.status() === 404,
    "the `ecom` module is not installed on this instance — there is no shop here",
  );
});

const SLUG = "e2e-gallery-tee";
const GALLERY = "e2e-fold-shots";
/** A minimal valid Section — a headline plus one paragraph. The block contract is typed
 *  inlines, not strings, and a wrong shape 422s the whole page save. */
const SECTION_BLOCK = {
  type: "section",
  headline: { type: "h2", inlines: [{ text: "About the tee" }] },
  content: [{ type: "p", inlines: [{ text: "Heavy cotton." }] }],
};

const PNG_2X2 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGM8UaHBwMDAxAAGABGqAWwlOJ85AAAAAElFTkSuQmCC",
  "base64",
);

/** A media row to hang the gallery items off. Hermetic (PQ-7): a cold scaffold has no
 *  catalogue, and CI only ever builds cold ones, so the spec creates what it needs. */
async function mediaId(request: APIRequestContext): Promise<string> {
  const res = await request.post("/api/media", {
    multipart: {
      file: { name: "e2e-gallery.png", mimeType: "image/png", buffer: PNG_2X2 },
      name: `e2e-gallery-${Date.now()}.png`,
    },
  });
  expect(res.status(), `media upload failed: ${await res.text()}`).toBe(201);
  return (await res.json()).id as string;
}

/**
 * A published sellable page under /shop carrying ONE gallery binding and a body section.
 *
 * Deliberately built with the gallery UNPLACED in the body and the sellable's `gallery_name`
 * NULL — the exact state that used to render a fold gallery by inference. The first
 * assertion is that it now renders none, because nobody chose one.
 */
async function provision(request: APIRequestContext): Promise<string> {
  const media = await mediaId(request);

  const found = await request.get(`/api/pages/shop/${SLUG}?preview=1`);
  let pageId: string;
  if (found.ok()) {
    pageId = (await found.json()).id as string;
  } else {
    const created = await request.post("/api/pages", {
      // `under_module_pillar` is the deliberate ack: the core page API otherwise refuses a
      // child of a module pillar (MODULE_PILLAR_PARENT) so an author does not create shop
      // items behind the module's back. A provisioning fixture IS the module's back.
      data: {
        slug: SLUG,
        title: "Fold Tee",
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
      title: "Fold Tee",
      html: "",
      js: "",
      scss: "",
      status: "published",
      content_mode: "blocks",
      blocks: [SECTION_BLOCK],
      galleries: [
        {
          name: GALLERY,
          title: "Studio shots",
          layout: "slide",
          lightbox: true,
          items: [{ media_id: media, alt: "the tee on a stand" }],
        },
      ],
    },
  });
  expect(put.ok(), `page save failed (${put.status()}): ${await put.text()}`).toBeTruthy();

  // THE GALLERY IS SITE DATA (BIND-01, 2026-08-17). The sellable validator answers "No gallery
  // named this exists on this site" from `/api/site-settings` `galleries` — it stopped reading
  // `page.galleries` when BACKLOG-0124 closed — while this fixture kept binding on the page,
  // which the page PUT still accepts. Every "CHOSEN gallery" case has 422'd since. Attributed
  // under BACKLOG-0154; the page copy above stays because the render path reads its items.
  const settings = await request.get("/api/site-settings");
  expect(settings.ok(), `site settings unreadable (${settings.status()})`).toBeTruthy();
  const current = await settings.json();
  const others = (current.galleries ?? []).filter((g: { name?: string }) => g?.name !== GALLERY);
  const bound = await request.put("/api/site-settings", {
    data: {
      galleries: [
        ...others,
        {
          name: GALLERY,
          title: "Studio shots",
          layout: "slide",
          lightbox: true,
          items: [{ media_id: media, alt: "the tee on a stand" }],
        },
      ],
    },
  });
  expect(bound.ok(), `site gallery bind failed (${bound.status()}): ${await bound.text()}`).toBeTruthy();

  const sellable = await request.put(`/api/modules/ecom/sellables/${pageId}`, {
    data: {
      sellable_kind: "physical_good",
      price_cents: 2800,
      currency: "USD",
      inventory_units: 5,
      gallery_name: null,
    },
  });
  expect(sellable.ok(), `sellable save failed: ${await sellable.text()}`).toBeTruthy();
  return pageId;
}

/** Choose (or clear) the product gallery the way the Commerce tab does. */
async function chooseGallery(
  request: APIRequestContext,
  pageId: string,
  name: string | null,
): Promise<number> {
  const res = await request.put(`/api/modules/ecom/sellables/${pageId}`, {
    data: {
      sellable_kind: "physical_good",
      price_cents: 2800,
      currency: "USD",
      inventory_units: 5,
      gallery_name: name,
    },
  });
  return res.status();
}

test.describe("ECOM-GAL-01 the product gallery above the fold", () => {
  test("AC-3 — no gallery renders above the fold until one is CHOSEN", async ({ page }) => {
    await provision(page.request);
    await page.goto(`/shop/${SLUG}`);

    // The precondition, asserted as a precondition: the page really does have a gallery
    // binding with an image in it. Without this the next assertion passes for the wrong
    // reason — a page with no galleries at all also shows no fold gallery, and a green
    // result whose precondition was absent is not a result.
    const read = await page.request.get(`/api/pages/shop/${SLUG}?preview=1`);
    const galleries = (await read.json()).galleries as { name: string; items: unknown[] }[];
    expect(galleries.map((g) => g.name)).toContain(GALLERY);
    expect(galleries.find((g) => g.name === GALLERY)!.items.length).toBeGreaterThan(0);

    // Under the OLD rule this exact page rendered its fold gallery — unplaced, blocks mode,
    // non-empty, first. That inference is gone.
    await expect(page.locator(".tlr-sellable__media")).toBeVisible();
    await expect(page.locator(`.tlr-sellable__media [data-gallery="${GALLERY}"]`)).toHaveCount(0);
  });

  test("AC-3 — the CHOSEN gallery renders above the fold", async ({ page }) => {
    const pageId = await provision(page.request);
    expect(await chooseGallery(page.request, pageId, GALLERY)).toBe(200);

    await page.goto(`/shop/${SLUG}`);
    const fold = page.locator(`.tlr-sellable__media [data-gallery="${GALLERY}"]`);
    await expect(fold).toHaveCount(1);
    // Rendered by CORE's emitter — the module places markup it cannot build (ADR-0046 §4).
    await expect(fold.locator("img").first()).toHaveAttribute("alt", "the tee on a stand");
  });

  test("AC-3/AC-7 — placing the gallery in Content no longer takes it off the fold", async ({
    page,
  }) => {
    // THE DEFECT, stated as a test. An author who wants product images above the fold and
    // ALSO places the gallery in the body used to lose the fold copy entirely — the more
    // explicit action produced the opposite result, silently. Now both render, because both
    // were asked for, and the Commerce control discloses the duplication rather than
    // resolving it behind the author's back.
    const pageId = await provision(page.request);
    expect(await chooseGallery(page.request, pageId, GALLERY)).toBe(200);

    const put = await page.request.put(`/api/pages/shop/${SLUG}`, {
      data: {
        title: "Fold Tee",
        html: "",
        js: "",
        scss: "",
        status: "published",
        content_mode: "blocks",
        blocks: [
          SECTION_BLOCK,
          { type: "image", gallery_name: GALLERY },
        ],
        galleries: [
          {
            name: GALLERY,
            title: "Studio shots",
            layout: "slide",
            lightbox: true,
            items: [{ media_id: await mediaId(page.request), alt: "the tee on a stand" }],
          },
        ],
      },
    });
    expect(put.ok(), `page save failed: ${await put.text()}`).toBeTruthy();

    await page.goto(`/shop/${SLUG}`);
    await expect(page.locator(`.tlr-sellable__media [data-gallery="${GALLERY}"]`)).toHaveCount(1);
    // Twice on the page in total: the chosen fold copy, and the one the author placed.
    await expect(page.locator(`[data-gallery="${GALLERY}"]`)).toHaveCount(2);
  });

  test("AC-1/AC-10 — a gallery name that names no binding is refused, not stored", async ({
    page,
  }) => {
    const pageId = await provision(page.request);
    expect(await chooseGallery(page.request, pageId, "e2e-not-a-gallery")).toBe(422);

    // The refusal did not half-apply: the sellable still reads back with no gallery.
    const read = await page.request.get(`/api/modules/ecom/sellables/${pageId}?preview=1`);
    expect((await read.json()).gallery_name).toBeNull();
  });

  test("AC-8 — the Sellable tab's fold control names the fallback when no gallery is chosen", async ({
    page,
  }) => {
    await provision(page.request);
    // The control moved from Commerce to the Sellable tab's fold band with the pitch
    // (v0.9.83 item 2, 2026-09-20). The bare route IS the Sellable (settings) tab.
    await page.goto(`/workbench/${SLUG}`);

    // Not a dropdown (John, 2026-09-20): a "+Product Image Gallery" util link that opens the
    // chooser from the right, and the fallback named in words beside it.
    const add = page.getByRole("button", { name: "+Product Image Gallery" });
    await expect(add).toBeVisible();
    // The ladder used to be invisible at every rung, which is how an author ended up
    // looking at a page they could not explain.
    // PQ-26: the fallback is the ONE sentence that survives — a consequence the author
    // cannot see from here.
    await expect(page.getByText(/the cover image shows instead/i)).toBeVisible();
    // The chooser lists the site's galleries as summary rows; choosing one closes it.
    await add.click();
    const panel = page.getByRole("dialog", { name: "Galleries" });
    await expect(panel).toBeVisible();
    await panel.locator(".tlr-add-choice").first().click();
    await expect(panel).toBeHidden();
    await expect(page.getByRole("button", { name: "Change" })).toBeVisible();
  });
});

// v1.1.6 cold review B-1 (John, 2026-11-24: "Product stays uncropped"). 0509 sent every default
// gallery to the server's `ar=4x3` crop, and the product fold's gallery is a core gallery, so a
// square bottle shot came back cut to 4:3 and sat letterboxed in the square tile. A product's
// picture is never cropped (John, 2026-09-08): the fold asks core for the uncropped `?w=` ladder,
// and the square box sellable.scss reserves holds the whole photo before and after the bytes.
const SQUARE_SLUG = "e2e-gallery-square-product";
const SQUARE_GALLERY = "e2e-fold-square";

async function provisionSquare(request: APIRequestContext): Promise<void> {
  const up = await request.post("/api/media", {
    multipart: {
      file: {
        name: "e2e-square.png",
        mimeType: "image/png",
        buffer: solidPng(1200, 1200, [70, 90, 110]),
      },
      name: `e2e-square-${Date.now()}.png`,
    },
  });
  expect(up.status(), `media upload failed: ${await up.text()}`).toBe(201);
  const media = (await up.json()).id as string;
  const gallery = {
    name: SQUARE_GALLERY,
    title: "Square shots",
    layout: "slide",
    lightbox: true,
    items: [{ media_id: media, alt: "a square bottle shot" }],
  };
  const settings = await request.get("/api/site-settings");
  await expectOk(settings, "site settings unreadable");
  const others = ((await settings.json()).galleries ?? []).filter(
    (g: { name?: string }) => g?.name !== SQUARE_GALLERY,
  );
  await expectOk(
    await request.put("/api/site-settings", {
      data: { galleries: [...others, gallery] },
    }),
    "could not bind the square gallery site-wide",
  );
  const found = await request.get(`/api/pages/shop/${SQUARE_SLUG}?preview=1`);
  let pageId: string;
  if (found.ok()) {
    pageId = (await found.json()).id as string;
  } else {
    const created = await request.post("/api/pages", {
      data: {
        slug: SQUARE_SLUG,
        title: "Square Bottle",
        html: "",
        js: "",
        scss: "",
        nav_area: "private",
        parent_slug: "shop",
        under_module_pillar: true,
      },
    });
    await expectOk(created, "could not create the product page");
    pageId = (await created.json()).id as string;
  }
  await expectOk(
    await request.put(`/api/pages/shop/${SQUARE_SLUG}`, {
      data: {
        title: "Square Bottle",
        html: "",
        js: "",
        scss: "",
        status: "published",
        content_mode: "blocks",
        blocks: [SECTION_BLOCK],
      },
    }),
    "could not put the product page",
  );
  await expectOk(
    await request.put(`/api/modules/ecom/sellables/${pageId}`, {
      data: {
        sellable_kind: "physical_good",
        price_cents: 2800,
        currency: "USD",
        inventory_units: 5,
        gallery_name: SQUARE_GALLERY,
      },
    }),
    "could not choose the fold gallery",
  );
}

test.describe("v1.1.6 B-1 a product photo is never cropped", () => {
  for (const width of [320, 1440] as const) {
    test(`at ${width}: the fold's square photo loads whole, with no ar= crop and zero layout shift`, async ({
      page,
    }) => {
      await provisionSquare(page.request);
      await page.setViewportSize({ width, height: 900 });
      const img = page
        .locator(
          `.tlr-sellable__media [data-gallery="${SQUARE_GALLERY}"] .tlr-gallery-image`,
        )
        .first();
      const box = () =>
        img.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return { w: r.width, h: r.height };
        });

      // Held: the media route never answers, so the box stands empty and must already be square.
      await page.route("**/api/media/**", () => {});
      await page.goto(`/shop/${SQUARE_SLUG}`);
      const held = await box();
      expect(
        Math.abs(held.w / held.h - 1),
        `held ${JSON.stringify(held)}`,
      ).toBeLessThan(0.02);
      await page.unroute("**/api/media/**");

      // The sources: the uncropped `?w=` ladder, never the server crop.
      await page.goto(`/shop/${SQUARE_SLUG}`);
      const src = (await img.getAttribute("src")) ?? "";
      const srcset = (await img.getAttribute("srcset")) ?? "";
      expect(src, "the fold src asks the server for a crop").not.toContain(
        "ar=",
      );
      expect(
        srcset,
        "the fold srcset asks the server for a crop",
      ).not.toContain("ar=");

      // ZERO SHIFT IN THE GALLERY'S OWN BOX, not the page's (Nathan, 2026-11-24). At 320 the page
      // does shift, by 0.0158, and not from the gallery: the buy row's controls are emitted
      // `hidden` and revealed by the cart's script (ECOM-FRESH-M3a, e2a5165f), and cart.scss
      // reserves one 44px row for them. At 320 the quantity and the two verbs wrap to two rows,
      // so the reveal grows the detail column by 56px and moves everything under it. It is the
      // same 0.0158 on a cold build of develop (v1.1.5), before B-1 existed, so this test scopes
      // to what B-1 rules on: no shift whose source is in the media column or crosses its box.
      // The page-wide figure rides along in the message so the buy-row shift stays visible.
      await page.evaluate(() => {
        type Rect = { left: number; right: number; top: number; bottom: number; width: number; height: number };
        type Shift = {
          value: number;
          hadRecentInput: boolean;
          sources?: { node: Node | null; previousRect: Rect; currentRect: Rect }[];
        };
        const w = window as unknown as { __cls: number; __galleryShifts: string[] };
        w.__cls = 0;
        w.__galleryShifts = [];
        const crosses = (r: Rect, m: DOMRect) =>
          r.width > 0 && r.height > 0 && r.left < m.right && r.right > m.left && r.top < m.bottom && r.bottom > m.top;
        new PerformanceObserver((list) => {
          const media = document.querySelector(".tlr-sellable__media");
          const box = media?.getBoundingClientRect();
          for (const e of list.getEntries() as unknown as Shift[]) {
            if (e.hadRecentInput) continue;
            w.__cls += e.value;
            for (const s of e.sources ?? []) {
              const inside = !!(media && s.node && media.contains(s.node));
              if (inside || (box && (crosses(s.previousRect, box) || crosses(s.currentRect, box))))
                w.__galleryShifts.push(
                  `${s.node?.nodeName ?? "(gone)"} ${JSON.stringify(s.previousRect)} -> ${JSON.stringify(s.currentRect)}`,
                );
            }
          }
        }).observe({ type: "layout-shift", buffered: true });
      });
      await img.evaluate((el) => ((el as HTMLImageElement).loading = "eager"));
      await expect
        .poll(
          () =>
            img.evaluate(
              (el) =>
                (el as HTMLImageElement).complete &&
                (el as HTMLImageElement).naturalWidth > 0,
            ),
          {
            timeout: 30_000,
          },
        )
        .toBe(true);
      const decoded = await img.evaluate((el) => {
        const i = el as HTMLImageElement;
        return i.naturalWidth / i.naturalHeight;
      });
      expect(
        Math.abs(decoded - 1),
        `the decoded file is ${decoded}:1, not the whole square`,
      ).toBeLessThan(0.02);
      const loaded = await box();
      expect(
        Math.abs(loaded.h - held.h),
        `the tile moved: ${held.h} to ${loaded.h}`,
      ).toBeLessThanOrEqual(0.5);
      const shifts = await page.evaluate(() => {
        const w = window as unknown as { __cls: number; __galleryShifts: string[] };
        return { cls: w.__cls, gallery: w.__galleryShifts };
      });
      expect(
        shifts.gallery,
        `the gallery's box shifted (page-wide CLS ${shifts.cls})`,
      ).toEqual([]);
    });
  }
});
