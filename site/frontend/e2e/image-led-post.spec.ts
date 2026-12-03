import {
  expect,
  test,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from "@playwright/test";

import { ADMIN_STATE } from "./admin-state";
import { solidPng } from "./png";

// BACKLOG-0505 — the image-led feature layout. A tag's feature layout set to `image-led` puts the
// cover in the wider column, the post's head (eyebrow and title), byline and lead section beside
// it, the rest of its words full width below, and stacks image first under the compose
// breakpoint. The title is drawn inside the post (the blog's head slot), and still once.

const STAMP = Date.now().toString().slice(-6);
const TAG = `il${STAMP}`;
const TITLE = "Hammered Rose Gold Band";
const COVERS = {
  landscape: [2400, 1600],
  portrait: [1600, 2000],
  square: [1800, 1800],
} as const;

test.describe.configure({ mode: "serial" });

let context: BrowserContext;
let page: Page;
let api: APIRequestContext;
const mediaIds: string[] = [];

async function publish(kind: keyof typeof COVERS): Promise<string> {
  const [w, h] = COVERS[kind];
  const name = `il-${kind}-${STAMP}.png`;
  const up = await api.post("/api/media", {
    multipart: {
      file: {
        name,
        mimeType: "image/png",
        buffer: solidPng(w, h, [120, 84, 60]),
      },
      name,
    },
  });
  expect(up.status()).toBe(201);
  const id = (await up.json()).id as string;
  mediaIds.push(id);
  const slug = `il-${kind}-${STAMP}`;
  const res = await api.post("/api/pages", {
    data: {
      slug,
      title: TITLE,
      html: "",
      js: "",
      scss: "",
      nav_area: "header",
      parent_slug: "blog",
      under_module_pillar: true,
      tag_slugs: [TAG],
    },
  });
  expect(res.ok()).toBeTruthy();
  const pub = await api.put(`/api/pages/blog/${slug}`, {
    data: {
      title: TITLE,
      html: "",
      js: "",
      scss: "",
      status: "published",
      thumbnail_media_id: id,
      content_mode: "blocks",
      blocks: [
        {
          type: "section",
          content: [
            {
              type: "p",
              inlines: [
                {
                  type: "text",
                  text: "A wide band in recycled rose gold, hammered by hand.",
                },
              ],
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
                  text: "The rest of the words, below the composition.",
                },
              ],
            },
          ],
        },
      ],
    },
  });
  expect(pub.ok(), await pub.text()).toBeTruthy();
  return slug;
}

const slugs: Record<string, string> = {};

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
  const tag = await api.post("/api/tags", {
    data: {
      slug: TAG,
      name: `Pieces ${STAMP}`,
      feature_layout: true,
      feature_variant: "image-led",
    },
  });
  expect(tag.ok()).toBeTruthy();
  for (const kind of Object.keys(COVERS) as Array<keyof typeof COVERS>)
    slugs[kind] = await publish(kind);
});

test.afterAll(async () => {
  try {
    for (const slug of Object.values(slugs))
      await api.delete(`/api/pages/blog/${slug}`);
    await api.delete(`/api/tags/${TAG}`);
    for (const id of mediaIds) await api.delete(`/api/media/${id}`);
  } catch {
    /* best-effort teardown */
  }
  await context?.close();
});

const box = async (sel: string) =>
  (await page.locator(sel).first().boundingBox())!;

test("BACKLOG-0505: image-led at 1440: the cover leads the larger column, the head, byline and lead beside it", async () => {
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const kind of Object.keys(COVERS) as Array<keyof typeof COVERS>) {
    await page.goto(`/blog/${slugs[kind]}`);
    const cover = await box(".tlr-post-featured-img");
    const h1 = await box("h1");
    const meta = await box(".tlr-post-meta");
    const lead = await box(".tlr-post-body > .tlr-section--lead:first-child");
    const later = await box(".tlr-post-body > .tlr-section:nth-of-type(2)");
    // The cover is LEFT of the title, and the title, byline and lead share one column beside it.
    expect(cover.x + cover.width, kind).toBeLessThanOrEqual(h1.x);
    expect(Math.abs(meta.x - h1.x), kind).toBeLessThanOrEqual(1);
    expect(Math.abs(lead.x - h1.x), kind).toBeLessThanOrEqual(1);
    expect(meta.y).toBeGreaterThan(h1.y);
    expect(lead.y).toBeGreaterThan(meta.y);
    // The whole photograph, at its own shape, never taller than the viewport less the header.
    const [w, h] = COVERS[kind];
    expect(Math.abs(cover.width / cover.height - w / h), kind).toBeLessThan(
      0.02,
    );
    expect(cover.y + cover.height, kind).toBeLessThanOrEqual(900);
    // The cover column is the larger one: a landscape cover is wider than the text column.
    if (kind === "landscape") expect(cover.width).toBeGreaterThan(h1.width);
    // The rest of the words run below the composition.
    expect(later.y, kind).toBeGreaterThanOrEqual(cover.y + cover.height);
    // One title, inside the post, and the structured data's headline is the title.
    expect(await page.locator("h1").count()).toBe(1);
    expect(await page.locator("article.tlr-post--image-led h1").count()).toBe(
      1,
    );
    const headline = await page.evaluate(
      () =>
        Array.from(
          document.querySelectorAll('script[type="application/ld+json"]'),
        )
          .map((s) => JSON.parse(s.textContent ?? "{}"))
          .flatMap((j) => (Array.isArray(j["@graph"]) ? j["@graph"] : [j]))
          .find((n) => n["@type"] === "BlogPosting")?.headline,
    );
    expect(headline).toBe(TITLE);
  }
});

test("BACKLOG-0505: image-led stacks image first under the compose breakpoint", async () => {
  for (const width of [320, 768]) {
    await page.setViewportSize({ width, height: 1024 });
    await page.goto(`/blog/${slugs.landscape}`);
    const ys = await page.evaluate(() =>
      [
        ".tlr-post-featured",
        "h1",
        ".tlr-post-meta",
        ".tlr-post-body > .tlr-section--lead",
        ".tlr-post-nav",
      ].map((s) =>
        Math.round(document.querySelector(s)!.getBoundingClientRect().y),
      ),
    );
    for (let i = 1; i < ys.length; i += 1)
      expect(ys[i - 1], `${width}: ${ys}`).toBeLessThan(ys[i]);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
  }
});

test("BACKLOG-0505: the cover lightbox and the wider renditions work in the image-led layout", async ({
  browser,
  baseURL,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/blog/${slugs.landscape}`);
  await page.locator(".tlr-post-featured-img").click();
  await expect(page.locator("dialog.tlr-gallery-zoom")).toHaveJSProperty(
    "open",
    true,
  );
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog.tlr-gallery-zoom")).toHaveJSProperty(
    "open",
    false,
  );

  // ~750 CSS px at 2x wants ~1500 device pixels: the 1600w rendition, not the fold's 900w.
  const ctx = await browser.newContext({
    baseURL,
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
  });
  const p = await ctx.newPage();
  await p.goto(`/blog/${slugs.landscape}`);
  const img = p.locator(".tlr-post-featured-img");
  await expect
    .poll(() =>
      img.evaluate((i: HTMLImageElement) => i.complete && i.currentSrc),
    )
    .toBeTruthy();
  expect(
    await img.evaluate((i: HTMLImageElement) => new URL(i.currentSrc).search),
  ).toBe("?w=1600");
  await ctx.close();
});

// The head is placed on the server and read back on hydration (BACKLOG-0205); a client
// navigation renders it from the loader. Either way: one title, inside the post, no hydration error.
test("BACKLOG-0505: one title after hydration and after following a link from the blog index", async () => {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/blog/${slugs.square}`);
  await page.waitForLoadState("networkidle");
  expect(await page.locator("h1").count()).toBe(1);
  await page.goto("/blog");
  await page.waitForLoadState("networkidle");
  await page.locator(`a[href$="/${slugs.portrait}"]`).first().click();
  await expect(page).toHaveURL(new RegExp(`/${slugs.portrait}$`));
  await expect(
    page.locator("article.tlr-post--image-led > .tlr-page-head h1"),
  ).toHaveText(TITLE);
  expect(await page.locator("h1").count()).toBe(1);
  expect(errors.filter((e) => /hydrat/i.test(e))).toEqual([]);
});
