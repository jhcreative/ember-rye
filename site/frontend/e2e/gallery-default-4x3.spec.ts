import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { expectOk } from "./expect-response";
import { solidPng } from "./png";

// BACKLOG-0509: the default gallery is a true 4:3 (John, 2026-11-23: "Fix it in v1.1.6").
//
// Before: the <img>'s height="300" was the used height, so a default gallery image was 300px tall
// at every width (224x300 in a grid cell, 352x300 on the slide rail), and the file was the
// uncropped ?w= rendition trimmed by object-fit. After: the same three promises 0499 made for the
// other aspects (grid-aspect.spec.ts), now for a gallery that never chose one:
//   1. the box is 4:3 at every width, held BEFORE a single image byte arrives (PQ-33);
//   2. nothing moves when the bytes land (the box after decode is the box before);
//   3. the bytes are the server's 4x3 crop: the source is square, so an uncropped file decodes 1:1.
//
// Hermetic (PQ-7): its own square image, its own page and site-bound galleries.

const SLUG = "e2e-gallery-default-4x3";
const GALLERIES = [
  { name: "e2e-default-grid", layout: "grid" },
  { name: "e2e-default-slide", layout: "slide" },
] as const;
const WIDTHS = [320, 768, 1440] as const;

async function provision(request: APIRequestContext): Promise<void> {
  const up = await request.post("/api/media", {
    multipart: {
      file: {
        name: "e2e-default-4x3.png",
        mimeType: "image/png",
        buffer: solidPng(1200, 1200, [110, 90, 70]),
      },
      name: `e2e-default-4x3-${Date.now()}.png`,
    },
  });
  expect(up.status(), `media upload failed: ${await up.text()}`).toBe(201);
  const media = (await up.json()).id as string;
  // No `aspect`: these are the galleries every live site already has.
  const galleries = GALLERIES.map((g) => ({
    ...g,
    title: `Default ${g.layout}`,
    lightbox: true,
    items: [1, 2, 3, 4, 5].map((n) => ({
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
    "could not bind the default galleries site-wide",
  );
  if ((await request.get(`/api/pages/${SLUG}?preview=1`)).status() === 404) {
    await expectOk(
      await request.post("/api/pages", {
        data: {
          slug: SLUG,
          title: "Default Galleries",
          html: "",
          js: "",
          scss: "",
          nav_area: "private",
        },
      }),
      "could not create the page",
    );
  }
  await expectOk(
    await request.put(`/api/pages/${SLUG}`, {
      data: {
        title: "Default Galleries",
        html: "",
        js: "",
        scss: "",
        status: "published",
        content_mode: "blocks",
        blocks: GALLERIES.map((g) => ({ type: "image", gallery_name: g.name })),
      },
    }),
    "could not put the page",
  );
}

type Box = { w: number; h: number };
const boxes = (page: Page, sel: string): Promise<Box[]> =>
  page.locator(sel).evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      return { w: r.width, h: r.height };
    }),
  );
const ratioOf = (b: Box) => b.w / b.h;
const near = (want: number) => (got: number) => Math.abs(got - want) < 0.02;

test.describe("BACKLOG-0509 the default gallery is 4:3", () => {
  test.beforeAll(async ({ browser }) => {
    test.setTimeout(120_000);
    const ctx = await browser.newContext({
      storageState: "e2e/.auth/admin.json",
    });
    await provision(ctx.request);
    await ctx.close();
  });

  for (const g of GALLERIES) {
    for (const width of WIDTHS) {
      test(`a default ${g.layout} gallery at ${width}: 4:3 before and after the bytes, and the bytes are the 4x3 crop`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 900 });
        const sel = `[data-gallery="${g.name}"] .tlr-gallery-image`;

        // 1. Held: the media route never answers, so every box stands empty.
        await page.route("**/api/media/**", () => {});
        await page.goto(`/${SLUG}`);
        const held = await boxes(page, sel);
        expect(held.length).toBe(5);
        expect(
          held.map(ratioOf).every(near(4 / 3)),
          `held ${JSON.stringify(held)}`,
        ).toBe(true);
        await page.unroute("**/api/media/**");

        // 2 and 3. Loaded: the same boxes, and the decoded file is 4:3.
        await page.goto(`/${SLUG}`);
        await page.locator(sel).evaluateAll((els) => {
          for (const el of els as HTMLImageElement[]) el.loading = "eager";
        });
        await page.waitForFunction(
          (s) =>
            [...document.querySelectorAll<HTMLImageElement>(s)].every(
              (i) => i.complete && i.naturalWidth > 0,
            ),
          sel,
          { timeout: 30000 },
        );
        const loaded = await boxes(page, sel);
        for (const [i, b] of loaded.entries()) {
          expect(
            Math.abs(b.h - held[i].h),
            `image ${i + 1} moved: ${held[i].h} to ${b.h}`,
          ).toBeLessThanOrEqual(0.5);
        }
        const decoded = await page
          .locator(sel)
          .evaluateAll((els) =>
            (els as HTMLImageElement[]).map(
              (i) => i.naturalWidth / i.naturalHeight,
            ),
          );
        expect(decoded.every(near(4 / 3)), `decoded ${decoded}`).toBe(true);
      });
    }
  }
});
