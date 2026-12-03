import {
  expect,
  test,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from "@playwright/test";

import { ADMIN_STATE } from "./admin-state";
import { imageScale, pageScale, phoneContext, pinchOut } from "./pinch";
import { solidPng } from "./png";

// The feature layout's cover (BACKLOG-0503): a post in the feature layout opens its cover in the
// house lightbox, the same dialog a gallery's zoom opens, at the largest file the library holds.
// Posts, tags and the cover are created here through the core API and removed in afterAll.

const STAMP = Date.now().toString().slice(-6);
const ZOOM_TAG = `fcz${STAMP}`; // feature layout, lightbox left at its default (on)
const PLAIN_TAG = `fcp${STAMP}`; // feature layout, lightbox off
const CAPTION = "Rose gold, hammered by hand";
const CREDIT = "Photo: the studio";
// Wider than every rendition the cover's srcset offers (1600w since BACKLOG-0504), so the
// lightbox's natural width proves it loaded the original, not a rendition.
const COVER_W = 2000;
const COVER_H = 1500;

test.describe.configure({ mode: "serial" });

let context: BrowserContext;
let page: Page;
let api: APIRequestContext;
let coverId = "";

async function publishPost(
  slug: string,
  title: string,
  tag: string,
): Promise<void> {
  const res = await api.post("/api/pages", {
    data: {
      slug,
      title,
      html: "",
      js: "",
      scss: "",
      nav_area: "header",
      parent_slug: "blog",
      under_module_pillar: true,
      tag_slugs: [tag],
    },
  });
  expect(res.ok(), `create ${slug} → ${res.status()}`).toBeTruthy();
  const pub = await api.put(`/api/pages/blog/${slug}`, {
    data: {
      title,
      html: "",
      js: "",
      scss: "",
      status: "published",
      thumbnail_media_id: coverId,
      content_mode: "blocks",
      blocks: [
        {
          type: "section",
          content: [
            {
              type: "p",
              inlines: [{ type: "text", text: "The piece, in a sentence." }],
            },
          ],
        },
        {
          type: "section",
          headline: { type: "h2", inlines: [{ text: "The Making" }] },
          content: [
            {
              type: "p",
              inlines: [
                {
                  type: "text",
                  text: "The rest of the words, below the fold.",
                },
              ],
            },
          ],
        },
      ],
    },
  });
  expect(
    pub.ok(),
    `publish ${slug} → ${pub.status()} ${await pub.text()}`,
  ).toBeTruthy();
}

test.beforeAll(async ({ browser, baseURL }) => {
  context = await browser.newContext({ storageState: ADMIN_STATE, baseURL });
  page = await context.newPage();
  api = context.request;

  const blog = await (await api.get("/api/pages/blog?preview=1")).json();
  expect(
    (
      await api.put("/api/pages/blog", {
        data: { ...blog, status: "published" },
      })
    ).ok(),
  ).toBeTruthy();

  const name = `fc-cover-${STAMP}.png`;
  const up = await api.post("/api/media", {
    multipart: {
      file: {
        name,
        mimeType: "image/png",
        buffer: solidPng(COVER_W, COVER_H, [120, 84, 60]),
      },
      name,
    },
  });
  expect(up.status(), `upload → ${await up.text()}`).toBe(201);
  coverId = (await up.json()).id as string;
  const meta = await api.patch(`/api/media/${coverId}`, {
    data: { caption: CAPTION, credit: CREDIT },
  });
  expect(meta.ok(), `caption → ${meta.status()}`).toBeTruthy();

  expect(
    (
      await api.post("/api/tags", {
        data: { slug: ZOOM_TAG, name: `Zoom ${STAMP}`, feature_layout: true },
      })
    ).ok(),
  ).toBeTruthy();
  expect(
    (
      await api.post("/api/tags", {
        data: {
          slug: PLAIN_TAG,
          name: `NoZoom ${STAMP}`,
          feature_layout: true,
          feature_lightbox: false,
        },
      })
    ).ok(),
  ).toBeTruthy();

  await publishPost(`fc-zoom-${STAMP}`, "The Zoom Piece", ZOOM_TAG);
  await publishPost(`fc-plain-${STAMP}`, "The Still Piece", PLAIN_TAG);
});

test.afterAll(async () => {
  try {
    const list = (await (await api.get("/api/pages")).json()) as Array<{
      slug: string;
      parent_slug: string | null;
    }>;
    for (const p of list) {
      if (p.parent_slug === "blog" && p.slug.includes(STAMP))
        await api.delete(`/api/pages/blog/${p.slug}`);
    }
    for (const t of [ZOOM_TAG, PLAIN_TAG]) await api.delete(`/api/tags/${t}`);
    if (coverId) await api.delete(`/api/media/${coverId}`);
  } catch {
    /* best-effort teardown */
  }
  await context?.close();
});

test("BACKLOG-0503: the feature cover opens in the house lightbox at the original's width, and Escape returns focus", async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/blog/fc-zoom-${STAMP}`);
  const coverImg = page.locator(".tlr-post-featured-img");
  const boxBefore = await coverImg.boundingBox();

  // The behaviour first: a click on the picture opens the dialog. On v1.1.5 nothing happens.
  await coverImg.click();
  const dialog = page.locator("dialog.tlr-gallery-zoom");
  await expect(dialog).toHaveJSProperty("open", true);

  // The largest file the library holds: the original, at its own pixels, never a rendition.
  const zoomImg = dialog.locator(".tlr-gallery-zoom-image");
  await expect
    .poll(() =>
      zoomImg.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth),
    )
    .toBe(COVER_W);
  // Never enlarged past its own pixels: the drawn box is at most the natural size.
  const drawn = (await zoomImg.boundingBox())!;
  expect(drawn.width).toBeLessThanOrEqual(COVER_W);

  // The cover's caption and credit, in the zoom's one figcaption; one image, so no traversal.
  const cap = dialog.locator(".tlr-gallery-zoom-caption");
  await expect(cap).toBeVisible();
  await expect(cap).toContainText(CAPTION);
  await expect(cap).toContainText(CREDIT);
  await expect(
    dialog.locator(".tlr-gallery-zoom-prev, .tlr-gallery-zoom-next"),
  ).toHaveCount(0);
  await expect(dialog.locator(".tlr-gallery-zoom-counter")).toHaveCount(0);

  await page.keyboard.press("Escape");
  await expect(dialog).toHaveJSProperty("open", false);
  const trigger = page.getByRole("button", { name: "Enlarge: The Zoom Piece" });
  await expect(trigger).toBeFocused();
  // Keyboard reachable: Enter on the focused control opens it again.
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveJSProperty("open", true);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveJSProperty("open", false);

  // The cover's reserved box did not move (PQ-33).
  const boxAfter = await coverImg.boundingBox();
  expect(boxAfter).toEqual(boxBefore);
  expect(
    await page
      .locator(".tlr-post-featured-zoom")
      .evaluate((b) => getComputedStyle(b).cursor),
  ).toBe("zoom-in");
});

test("BACKLOG-0503: with the tag's lightbox off the cover is a plain picture", async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/blog/fc-plain-${STAMP}`);
  await expect(page.locator(".tlr-post-featured-img")).toBeVisible();
  await expect(page.locator(".tlr-post-featured button")).toHaveCount(0);
  await page.locator(".tlr-post-featured-img").click();
  await expect(page.locator("dialog.tlr-gallery-zoom")).toHaveCount(0);
});

test("BACKLOG-0503: the tag editor shows the lightbox setting under the feature layout, and saves it", async () => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/workbench/content/tags");
  await page.getByText(`Zoom ${STAMP}`, { exact: true }).click();
  const layout = page.locator("#edit-tag-feature-layout");
  const lightbox = page.locator("#edit-tag-feature-lightbox");
  await expect(layout).toBeChecked();
  await expect(lightbox).toBeChecked(); // never set: on by default
  await page.getByText("The cover opens full size in the lightbox").click();
  await expect(lightbox).not.toBeChecked();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect
    .poll(
      async () =>
        (
          (await (await api.get("/api/tags")).json()) as Array<{
            slug: string;
            feature_lightbox: boolean;
          }>
        ).find((t) => t.slug === ZOOM_TAG)?.feature_lightbox,
    )
    .toBe(false);
  // The setting belongs to the layout: with the layout unticked it is not offered.
  await page.getByText(`Zoom ${STAMP}`, { exact: true }).click();
  await page.locator("label[for='edit-tag-feature-layout']").click();
  await expect(page.locator("#edit-tag-feature-lightbox")).toHaveCount(0);
});

// BACKLOG-0504 — the cover's srcset carries the library's wider renditions, and the browser
// takes the one the cover is drawn at. The 400px fold is unchanged on a desktop (400w at 1x,
// 900w at 2x); a 3x phone, whose cover is ~360 CSS px, takes 1600w where it took an upscaled
// 900w before.
test("BACKLOG-0504: the cover takes the rendition its drawn width needs, and the 400px fold is unchanged", async ({ browser, baseURL }) => {
  const chosen = async (width: number, height: number, deviceScaleFactor: number) => {
    const ctx = await browser.newContext({ baseURL, viewport: { width, height }, deviceScaleFactor });
    const p = await ctx.newPage();
    await p.goto(`/blog/fc-zoom-${STAMP}`);
    const img = p.locator(".tlr-post-featured-img");
    await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.complete && i.currentSrc)).toBeTruthy();
    const src = await img.evaluate((i: HTMLImageElement) => new URL(i.currentSrc).search);
    await ctx.close();
    return src;
  };
  expect(await chosen(390, 844, 3)).toBe("?w=1600");
  expect(await chosen(1280, 800, 1)).toBe("?w=400");
  expect(await chosen(1280, 800, 2)).toBe("?w=900");
});

// BACKLOG-0521 — on a phone the cover's photo pinch-zooms and pans by the gallery's own hands
// (lib/photo-pinch.ts), and only the photo moves. Red on v1.1.7: the skin's `touch-action: none`
// turned the browser's zoom off and nothing replaced it, so the photo stayed at 1×. The touches
// are real two-point CDP input (e2e/pinch.ts); a phone on heather-reilly.com still closes it.
// Each 0521 case sets its own precondition: the 0503 tag-editor test above turns this tag's
// lightbox OFF and unticks its layout (the file runs serial), so without this the cover is a plain
// picture and there is no zoom control to tap (found at the v1.1.8 Tier 3, 2026-11-30).
async function zoomTagOn(): Promise<void> {
  const res = await api.put(`/api/tags/${ZOOM_TAG}`, {
    data: { name: `Zoom ${STAMP}`, feature_layout: true, feature_lightbox: true },
  });
  expect(res.ok(), `zoom tag → ${res.status()}: ${await res.text()}`).toBeTruthy();
}

for (const width of [320, 390, 768]) {
  test(`BACKLOG-0521: at ${width} a two-finger pinch zooms the cover's photo, the ✕ and caption stay put, and it reopens at rest`, async ({
    browser,
    baseURL,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "two-point touch is CDP input, Chromium only");
    await zoomTagOn();
    const ctx = await phoneContext(browser, baseURL, width);
    const p = await ctx.newPage();
    await p.goto(`/blog/fc-zoom-${STAMP}`);
    await p.locator(".tlr-post-featured-zoom").tap();
    const dialog = p.locator("dialog.tlr-gallery-zoom");
    await expect(dialog).toHaveJSProperty("open", true);
    const img = dialog.locator(".tlr-gallery-zoom-image");
    await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBe(COVER_W);
    await p.waitForTimeout(400); // the dialog's open motion (--tlr-motion-reveal) has settled

    const close = dialog.locator(".tlr-gallery-zoom-close");
    const cap = dialog.locator(".tlr-gallery-zoom-caption");
    const closeBefore = await close.boundingBox();
    const capBefore = await cap.boundingBox();
    // At 320 the ✕ keeps its 2.5rem target, clear of the caption.
    expect(closeBefore!.width).toBeGreaterThanOrEqual(40);
    expect(closeBefore!.y + closeBefore!.height).toBeLessThanOrEqual(capBefore!.y);

    await pinchOut(p, img);
    expect(await imageScale(img)).toBeGreaterThan(1.5);
    expect(await pageScale(p)).toBe(1); // the page itself never zoomed
    expect(await close.boundingBox()).toEqual(closeBefore);
    expect(await cap.boundingBox()).toEqual(capBefore);

    await close.tap();
    await expect(dialog).toHaveJSProperty("open", false);
    // Closed zoomed, reopened at rest: the whole photograph again.
    await p.locator(".tlr-post-featured-zoom").tap();
    await expect(dialog).toHaveJSProperty("open", true);
    expect(await imageScale(img)).toBe(1);
    await p.waitForTimeout(400);
    // A pinch that starts on the caption zooms neither the photo nor the page. Already true on
    // v1.1.7 (the caption sits inside the skin's `touch-action: none` figure); held here so the
    // move to the shared helper cannot lose it.
    await pinchOut(p, cap);
    expect(await pageScale(p)).toBe(1);
    expect(await imageScale(img)).toBe(1);
    await ctx.close();
  });
}
