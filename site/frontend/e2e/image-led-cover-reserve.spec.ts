import {
  expect,
  test,
  type APIRequestContext,
  type BrowserContext,
  type Route,
} from "@playwright/test";

import { ADMIN_STATE } from "./admin-state";
import { solidPng } from "./png";

// BACKLOG-0518 — an image-led cover reserves its box whatever its source width. The image-led
// variant (0505) draws the cover at `min(100%, cover-cap × w / h)`, a width CSS can write before a
// byte arrives, so the size pair the template knows is safe to send for any source. Until 0518 the
// pair was held back for a source narrower than the 900w rendition (0204's rule for the text-led
// fold), so the cover's button drew 72×72 until the picture decoded, then grew, and moved every
// word beside and below it: CLS 0.10 / 0.50 / 0.25 at 1440 / 768 / 390 on hrh-v116 (an 823×588
// cover). This spec holds the cover's bytes back, reads the box the page drew without them, lets
// them through, and asks for the same box and no layout shift.
//
// The text-led fold keeps 0204's rule, and the second test pins it: a narrow cover there still
// renders with no size pair, the markup it had before 0518.

const STAMP = Date.now().toString().slice(-6);
const COVER = [823, 588] as const; // the hrh-v116 engagement ring's source
const TAGS = { imageLed: `ilr${STAMP}`, textLed: `tlr${STAMP}` } as const;
const SLUGS = {
  imageLed: `ilr-ring-${STAMP}`,
  textLed: `tlr-ring-${STAMP}`,
} as const;
const WIDTHS = [1440, 768, 390] as const;

test.describe.configure({ mode: "serial" });

let context: BrowserContext;
let api: APIRequestContext;
let mediaId = "";

async function publish(slug: string, tag: string): Promise<void> {
  const res = await api.post("/api/pages", {
    data: {
      slug,
      title: "Hand Forged Platinum Engagement Ring",
      html: "",
      js: "",
      scss: "",
      nav_area: "header",
      parent_slug: "blog",
      under_module_pillar: true,
      tag_slugs: [tag],
    },
  });
  expect(res.ok(), await res.text()).toBeTruthy();
  const pub = await api.put(`/api/pages/blog/${slug}`, {
    data: {
      title: "Hand Forged Platinum Engagement Ring",
      html: "",
      js: "",
      scss: "",
      status: "published",
      thumbnail_media_id: mediaId,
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
                  text: "An oval diamond between smaller round diamonds in bezels, in platinum.",
                },
              ],
            },
          ],
        },
        {
          type: "section",
          headline: { type: "h2", inlines: [{ text: "The Story" }] },
          content: [
            {
              type: "p",
              inlines: [
                { type: "text", text: "The words below the composition." },
              ],
            },
          ],
        },
      ],
    },
  });
  expect(pub.ok(), await pub.text()).toBeTruthy();
}

test.beforeAll(async ({ browser, baseURL }) => {
  context = await browser.newContext({ storageState: ADMIN_STATE, baseURL });
  api = context.request;
  const blog = await (await api.get("/api/pages/blog?preview=1")).json();
  expect(
    (
      await api.put("/api/pages/blog", {
        data: { ...blog, status: "published" },
      })
    ).ok(),
  ).toBeTruthy();
  for (const [slug, variant] of [
    [TAGS.imageLed, "image-led"],
    [TAGS.textLed, "text-led"],
  ] as const) {
    const tag = await api.post("/api/tags", {
      data: {
        slug,
        name: `Rings ${slug}`,
        feature_layout: true,
        feature_variant: variant,
      },
    });
    expect(tag.ok(), await tag.text()).toBeTruthy();
  }
  const name = `ilr-cover-${STAMP}.png`;
  const up = await api.post("/api/media", {
    multipart: {
      file: {
        name,
        mimeType: "image/png",
        buffer: solidPng(COVER[0], COVER[1], [96, 104, 112]),
      },
      name,
    },
  });
  expect(up.status()).toBe(201);
  const media = await up.json();
  mediaId = media.id as string;
  // The library knows the source's size: the pair the template can send.
  expect([media.width, media.height]).toEqual([...COVER]);
  await publish(SLUGS.imageLed, TAGS.imageLed);
  await publish(SLUGS.textLed, TAGS.textLed);
});

test.afterAll(async () => {
  try {
    for (const slug of Object.values(SLUGS))
      await api.delete(`/api/pages/blog/${slug}`);
    for (const slug of Object.values(TAGS))
      await api.delete(`/api/tags/${slug}`);
    if (mediaId) await api.delete(`/api/media/${mediaId}`);
  } catch {
    /* best-effort teardown */
  }
  await context?.close();
});

for (const width of WIDTHS) {
  test(`BACKLOG-0518: an image-led ${COVER.join("×")} cover holds its box before its bytes arrive, CLS 0 at ${width}`, async ({
    browser,
    baseURL,
  }) => {
    // A fresh, anonymous context per width: a visitor's first view, nothing cached.
    const ctx = await browser.newContext({
      baseURL,
      viewport: { width, height: 900 },
    });
    const page = await ctx.newPage();
    await page.addInitScript(() => {
      const w = window as unknown as { __cls: number; __shifts: string[] };
      w.__cls = 0;
      w.__shifts = [];
      new PerformanceObserver((list) => {
        for (const e of list.getEntries() as unknown as {
          value: number;
          hadRecentInput: boolean;
          sources?: { node: Node | null }[];
        }[]) {
          if (e.hadRecentInput) continue;
          w.__cls += e.value;
          w.__shifts.push(
            `${e.value.toFixed(4)} ${(e.sources ?? []).map((s) => (s.node as Element | null)?.className || s.node?.nodeName).join(", ")}`,
          );
        }
      }).observe({ type: "layout-shift", buffered: true });
    });
    // Hold every request for the cover's bytes until the held box has been read.
    const held: Route[] = [];
    let release = false;
    await page.route(new RegExp(`/api/media/${mediaId}`), (route) => {
      if (release) return route.continue();
      held.push(route);
    });
    await page.goto(`/blog/${SLUGS.imageLed}`, {
      waitUntil: "domcontentloaded",
    });
    await expect(page.locator("article.tlr-post--image-led")).toHaveCount(1);
    const img = page.locator(".tlr-post-featured-img");
    const rect = (sel: string) =>
      page.evaluate((s) => {
        const r = document.querySelector(s)!.getBoundingClientRect();
        return { x: r.x, y: r.y + window.scrollY, w: r.width, h: r.height };
      }, sel);
    await page.waitForTimeout(300); // let first layout settle with the bytes still held
    const before = {
      cover: await rect(".tlr-post-featured-img"),
      lead: await rect(".tlr-post-body > .tlr-section--lead"),
      decoded: await img.evaluate((i: HTMLImageElement) => i.naturalWidth > 0),
    };
    expect(before.decoded, "the cover's bytes were not held").toBe(false);
    release = true;
    for (const r of held.splice(0)) await r.continue();
    await expect
      .poll(
        () =>
          img.evaluate(
            (i: HTMLImageElement) => i.complete && i.naturalWidth > 0,
          ),
        {
          timeout: 30_000,
        },
      )
      .toBe(true);
    await page.evaluate(
      () =>
        new Promise((r) =>
          requestAnimationFrame(() => requestAnimationFrame(r)),
        ),
    );
    const after = {
      cover: await rect(".tlr-post-featured-img"),
      lead: await rect(".tlr-post-body > .tlr-section--lead"),
    };
    const cls = await page.evaluate(() => {
      const w = window as unknown as { __cls: number; __shifts: string[] };
      return { value: w.__cls, shifts: w.__shifts };
    });
    const note = `at ${width}: held ${JSON.stringify(before.cover)} → loaded ${JSON.stringify(after.cover)}; CLS ${cls.value.toFixed(4)} [${cls.shifts.join(" | ")}]`;
    // The box drawn without the bytes IS the loaded box.
    expect(Math.abs(after.cover.w - before.cover.w), note).toBeLessThanOrEqual(
      0.5,
    );
    expect(Math.abs(after.cover.h - before.cover.h), note).toBeLessThanOrEqual(
      0.5,
    );
    // At the cover's own shape, not a guess.
    expect(
      Math.abs(after.cover.w / after.cover.h - COVER[0] / COVER[1]),
      note,
    ).toBeLessThan(0.02);
    // Nothing beside or below it moved, and the page did not shift.
    expect(Math.abs(after.lead.y - before.lead.y), note).toBeLessThanOrEqual(
      0.5,
    );
    expect(cls.value, note).toBeLessThan(0.001);
    await ctx.close();
  });
}

test("BACKLOG-0518: the text-led fold keeps 0204's rule, a narrow cover sends no size pair", async ({
  browser,
  baseURL,
}) => {
  const ctx = await browser.newContext({
    baseURL,
    viewport: { width: 1440, height: 900 },
  });
  const page = await ctx.newPage();
  await page.goto(`/blog/${SLUGS.textLed}`);
  await expect(page.locator("article.tlr-post--feature")).toHaveCount(1);
  const figure = page.locator("figure.tlr-post-featured");
  await expect(figure).toHaveCount(1);
  expect(await figure.getAttribute("style")).toBeNull();
  const img = page.locator(".tlr-post-featured-img");
  expect(await img.getAttribute("width")).toBeNull();
  expect(await img.getAttribute("height")).toBeNull();
  await ctx.close();
});
