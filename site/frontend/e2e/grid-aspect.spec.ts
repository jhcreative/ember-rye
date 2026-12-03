import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { expectOk } from "./expect-response";
import { solidPng } from "./png";

// BACKLOG-0499 — the aspect option on image grids and on a pillar's child cards.
//
// The unit suite (app/lib/grid-aspect.test.ts) proves the emitted markup. THIS spec proves the
// two things only a browser can (the ALBUM-03 lesson, album-card-grid.spec.ts E2E-2):
//   3a. the crop is REAL: the decoded image is the chosen ratio. An aspect the server does not
//       allowlist answers 200 with the UNCROPPED file, which every string assertion passes.
//   3b. no layout shift: the box has the chosen ratio BEFORE a single image byte arrives (the
//       media route is held), so nothing moves when the picture lands (PQ-33).
//   4.  a pillar that never chose stays 4:3.
//
// Hermetic (PQ-7): its own square image, its own page and site-bound galleries, and its own
// pillar with one child. Not album-fixture: album-card-grid.spec.ts asserts that pillar's 4:3
// in a parallel worker, so changing it here would race that spec.

const SLUG = "e2e-grid-aspect";
const PILLAR = "e2e-aspect-films";
const CHILD = "e2e-aspect-still";
const GALLERIES = [
  { name: "e2e-aspect-portrait", layout: "grid", aspect: "4:5" },
  { name: "e2e-aspect-film", layout: "slide", aspect: "16:9" },
] as const;

async function provision(request: APIRequestContext): Promise<void> {
  const up = await request.post("/api/media", {
    multipart: {
      file: {
        name: "e2e-aspect.png",
        mimeType: "image/png",
        buffer: solidPng(1200, 1200, [70, 90, 110]),
      },
      name: `e2e-aspect-${Date.now()}.png`,
    },
  });
  expect(up.status(), `media upload failed: ${await up.text()}`).toBe(201);
  const media = (await up.json()).id as string;
  const galleries = GALLERIES.map((g) => ({
    ...g,
    title: `Aspect ${g.aspect}`,
    lightbox: true,
    items: [1, 2, 3].map((n) => ({
      media_id: media,
      alt: `A test swatch, number ${n}`,
    })),
  }));
  const settings = await request.get("/api/site-settings");
  await expectOk(settings, "site settings unreadable");
  const names = new Set<string>(GALLERIES.map((g) => g.name));
  const others = ((await settings.json()).galleries ?? []).filter(
    (g: { name?: string }) => !names.has(g?.name ?? ""),
  );
  await expectOk(
    await request.put("/api/site-settings", {
      data: { galleries: [...others, ...galleries] },
    }),
    "could not bind the aspect galleries site-wide",
  );
  if ((await request.get(`/api/pages/${SLUG}?preview=1`)).status() === 404) {
    await expectOk(
      await request.post("/api/pages", {
        data: {
          slug: SLUG,
          title: "Grid Aspect",
          html: "",
          js: "",
          scss: "",
          nav_area: "private",
        },
      }),
      "could not create the aspect page",
    );
  }
  // The pillar is a header page (a child may only hang off one) made before its child.
  const ensure = async (slug: string, parent?: string) => {
    const path = parent ? `${parent}/${slug}` : slug;
    if ((await request.get(`/api/pages/${path}?preview=1`)).status() !== 404)
      return;
    const data: Record<string, unknown> = {
      slug,
      title: slug,
      html: "",
      js: "",
      scss: "",
    };
    if (parent) data.parent_slug = parent;
    else data.nav_area = "header";
    await expectOk(
      await request.post("/api/pages", { data }),
      `could not create ${path}`,
    );
  };
  await ensure(PILLAR);
  await setCardAspect(request, null);
  await ensure(CHILD, PILLAR);
  await expectOk(
    await request.put(`/api/pages/${PILLAR}/${CHILD}`, {
      data: {
        title: "A Still",
        html: "",
        js: "",
        scss: "",
        status: "published",
        content_mode: "blocks",
        thumbnail_media_id: media,
      },
    }),
    "could not put the pillar's child",
  );
  await expectOk(
    await request.put(`/api/pages/${SLUG}`, {
      data: {
        title: "Grid Aspect",
        html: "",
        js: "",
        scss: "",
        status: "published",
        content_mode: "blocks",
        blocks: GALLERIES.map((g) => ({ type: "image", gallery_name: g.name })),
      },
    }),
    "could not put the aspect page",
  );
}

async function setCardAspect(
  request: APIRequestContext,
  aspect: string | null,
): Promise<void> {
  await expectOk(
    await request.put(`/api/pages/${PILLAR}`, {
      data: {
        title: "Films",
        html: "",
        js: "",
        scss: "",
        status: "published",
        content_mode: "blocks",
        card_aspect: aspect,
      },
    }),
    "could not set the pillar's card aspect",
  );
}

/** Every matched image's rendered box ratio, read while no image byte has arrived. */
async function heldBoxRatios(
  page: Page,
  path: string,
  selector: string,
): Promise<number[]> {
  await page.route("**/api/media/**", () => {}); // never answered: the boxes stand empty
  await page.goto(path);
  const ratios = await page.locator(selector).evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      return (el as HTMLImageElement).naturalWidth === 0 && r.height > 0
        ? r.width / r.height
        : -1;
    }),
  );
  await page.unroute("**/api/media/**");
  return ratios;
}

/** Every matched image's DECODED ratio, from the bytes the server sent. */
async function decodedRatios(
  page: Page,
  path: string,
  selector: string,
): Promise<number[]> {
  await page.goto(path);
  await page.locator(selector).evaluateAll((els) => {
    for (const el of els as HTMLImageElement[]) el.loading = "eager";
  });
  await page.waitForFunction(
    (sel) =>
      [...document.querySelectorAll<HTMLImageElement>(sel)].every(
        (i) => i.complete && i.naturalWidth > 0,
      ),
    selector,
    { timeout: 30000 },
  );
  return page
    .locator(selector)
    .evaluateAll((els) =>
      (els as HTMLImageElement[]).map((i) => i.naturalWidth / i.naturalHeight),
    );
}

const near = (want: number) => (got: number) => Math.abs(got - want) < 0.02;

test.describe("BACKLOG-0499 the aspect option", () => {
  test.beforeAll(async ({ browser }) => {
    test.setTimeout(120_000);
    const ctx = await browser.newContext({
      storageState: "e2e/.auth/admin.json",
    });
    await provision(ctx.request);
    await ctx.close();
  });

  for (const g of GALLERIES) {
    const sel = `[data-gallery="${g.name}"] .tlr-gallery-image`;
    const [w, h] = g.aspect.split(":").map(Number);
    test(`a ${g.layout} gallery at ${g.aspect}: the box holds its shape empty, and the bytes are the crop`, async ({
      page,
    }) => {
      const held = await heldBoxRatios(page, `/${SLUG}`, sel);
      expect(held.length).toBe(3);
      expect(held.every(near(w / h)), `held boxes ${held}`).toBe(true);
      const decoded = await decodedRatios(page, `/${SLUG}`, sel);
      expect(decoded.every(near(w / h)), `decoded ${decoded}`).toBe(true);
    });
  }

  test("a pillar's cards at 16:9, then back to null and today's 4:3", async ({
    page,
  }) => {
    const sel = ".tlr-page-card-img";
    try {
      await setCardAspect(page.request, "16:9");
      expect(
        (await heldBoxRatios(page, `/${PILLAR}`, sel)).every(near(16 / 9)),
      ).toBe(true);
      expect(
        (await decodedRatios(page, `/${PILLAR}`, sel)).every(near(16 / 9)),
      ).toBe(true);
    } finally {
      await setCardAspect(page.request, null);
    }
    expect(
      (await decodedRatios(page, `/${PILLAR}`, sel)).every(near(4 / 3)),
    ).toBe(true);
    await expect(page.locator(".tlr-page-card-grid")).not.toHaveAttribute(
      "data-aspect",
      /.*/,
    );
  });
});
