/**
 * BACKLOG-0377 — one caption voice: every caption centres under its own picture.
 *
 * A caption belongs to the picture above it, so its words centre on that picture (John,
 * 2026-09-22, for the Image block; 2026-10-05, for the post cover: "center align captions in
 * these posts as in botanicals and inline below already does correctly"). Three captions, one
 * rule, measured at 1280 and 375:
 *
 *   - a post's cover (0342), landscape AND portrait — the portrait is narrower than the fold's
 *     400px column, so centring in the column would not be centring on the picture;
 *   - an inline Image block;
 *   - a floated Section image (0372).
 *
 * WHAT IS MEASURED: the WORDS, not the <figcaption>'s box. A left-aligned caption's box is as
 * wide as a centred one's; only the text inside it moves. Each line block of the caption (the
 * caption, then the credit, on their own lines) is measured with a DOM Range, and its centre
 * must sit on the picture's centre within 1px. On v1.0.4 the cover fails at 1280 (the desktop
 * fold set it left, blog-post.scss:50-58).
 *
 * Hermetic: its own pictures, its own posts and page, read under ?preview=1 on the signed-in
 * session.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const LANDSCAPE = readFileSync(
  fileURLToPath(new URL("./fixtures/video-cover-1920x1080.jpg", import.meta.url)),
);
const PORTRAIT = readFileSync(
  fileURLToPath(new URL("./fixtures/portrait-960x1440.jpg", import.meta.url)),
);
const POST_LANDSCAPE = "e2e-caption-centred-landscape";
const POST_PORTRAIT = "e2e-caption-centred-portrait";
const PAGE = "e2e-caption-centred-page";
const CAPTION = "Domenico Remps, Cabinet of Curiosities, 1690s.";
const CREDIT = "Public domain";

async function upload(request: APIRequestContext, buffer: Buffer, tag: string): Promise<string> {
  const res = await request.post("/api/media", {
    multipart: {
      file: { name: `${tag}.jpg`, mimeType: "image/jpeg", buffer },
      name: `${tag}-${Date.now()}.jpg`,
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  const id = (await res.json()).id as string;
  const words = await request.patch(`/api/media/${id}`, {
    data: { alt: "A cabinet of curiosities", caption: CAPTION, credit: CREDIT },
  });
  expect(words.status(), await words.text()).toBe(200);
  return id;
}

async function writePost(request: APIRequestContext, slug: string, cover: string) {
  const found = await request.get(`/api/pages/blog/${slug}?preview=1`);
  if (!found.ok()) {
    const created = await request.post("/api/pages", {
      data: {
        slug, title: slug, parent_slug: "blog", under_module_pillar: true,
        nav_area: "private", html: "", js: "", scss: "",
      },
    });
    expect(created.status(), await created.text()).toBe(201);
  }
  const put = await request.put(`/api/pages/blog/${slug}`, {
    data: {
      title: slug, html: "", js: "", scss: "", status: "published",
      // Backdated, so these posts never become the newest on the instance: post-detail-ssr's
      // AC-10.04 runs after this spec and asserts its own post is the end of the timeline.
      published_at: "2020-01-01T09:00:00Z",
      content_mode: "blocks", thumbnail_media_id: cover, hero_media_id: null,
      blocks: [{ type: "section", content: [{ type: "p", inlines: [{ text: "The opening line." }] }] }],
    },
  });
  expect(put.status(), await put.text()).toBe(200);
}

async function putPage(request: APIRequestContext, slug: string, blocks: unknown[]) {
  const existing = await request.get(`/api/pages/${slug}?preview=1`);
  if (existing.status() === 404) {
    const created = await request.post("/api/pages", {
      data: { slug, title: slug, html: "", js: "", scss: "", nav_area: "private" },
    });
    expect(created.ok(), await created.text()).toBeTruthy();
  }
  const put = await request.put(`/api/pages/${slug}`, {
    data: { title: slug, html: "", js: "", scss: "", content_mode: "blocks", blocks, status: "published" },
  });
  expect(put.ok(), await put.text()).toBeTruthy();
}

/**
 * The picture's centre and the centre of each line block of its caption's WORDS. A caption
 * with block children (the cover's caption + credit spans) is measured per child; a caption of
 * plain text is measured whole. A Range's rect is the text's own extent, not the element's box.
 */
async function centres(page: Page, img: string, caption: string) {
  return page.evaluate(
    ([imgSel, capSel]) => {
      const pic = document.querySelector(imgSel)!.getBoundingClientRect();
      const cap = document.querySelector(capSel)!;
      const blocks = cap.querySelectorAll(":scope > span");
      const parts = blocks.length ? Array.from(blocks) : [cap];
      const words = parts.map((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const r = range.getBoundingClientRect();
        return { text: (el.textContent ?? "").trim(), centre: r.left + r.width / 2, width: r.width };
      });
      return { picture: pic.left + pic.width / 2, pictureWidth: pic.width, words };
    },
    [img, caption] as const,
  );
}

const CASES = [
  { name: "the cover (landscape)", path: `/blog/${POST_LANDSCAPE}?preview=1`, img: ".tlr-post-featured-img", cap: ".tlr-post-featured-caption" },
  { name: "the cover (portrait)", path: `/blog/${POST_PORTRAIT}?preview=1`, img: ".tlr-post-featured-img", cap: ".tlr-post-featured-caption" },
  { name: "an inline image", path: `/${PAGE}?preview=1`, img: ".tlr-image-figure img", cap: ".tlr-image-caption" },
  { name: "a float", path: `/${PAGE}?preview=1`, img: ".tlr-section-figure img", cap: "figcaption.tlr-section-figure-caption" },
] as const;

test.describe("BACKLOG-0377 — every caption centres under its picture", () => {
  test.beforeAll(async ({ request }) => {
    test.setTimeout(90000);
    const probe = await request.get("/api/modules/blog/index");
    expect(probe.status(), "the blog module is installed").not.toBe(404);
    const landscape = await upload(request, LANDSCAPE, "e2e-caption-landscape");
    const portrait = await upload(request, PORTRAIT, "e2e-caption-portrait");
    await writePost(request, POST_LANDSCAPE, landscape);
    await writePost(request, POST_PORTRAIT, portrait);
    await putPage(request, PAGE, [
      {
        type: "section",
        keep_narrow: false,
        content: [{ type: "p", inlines: [{ type: "text", text: "Prose wraps around the plate. ".repeat(30) }] }],
        image: { type: "figure", media_id: landscape, alt: "A plate", placement: "float-right", float_width: 400, caption: CAPTION },
      },
      { type: "image", media_id: landscape, alt: "Another plate", caption: CAPTION },
    ]);
  });

  for (const [vp, width, height] of [["1280", 1280, 900], ["375", 375, 812]] as const) {
    for (const c of CASES) {
      test(`${vp}: ${c.name}`, async ({ page }, info) => {
        await page.setViewportSize({ width, height });
        await page.goto(c.path);
        await expect(page.locator(c.img).first()).toBeVisible();
        await page.waitForFunction((sel) => (document.querySelector(sel) as HTMLImageElement)?.complete, c.img);
        const m = await centres(page, c.img, c.cap);
        expect(m.words.length, "the caption has words").toBeGreaterThan(0);
        for (const w of m.words) {
          // At the picture's width: the words wrap inside the picture's edges, never past them.
          expect(w.width, `"${w.text}" is ${w.width.toFixed(1)}px, the picture ${m.pictureWidth.toFixed(1)}px`).toBeLessThanOrEqual(m.pictureWidth + 1);
          expect(
            Math.abs(w.centre - m.picture),
            `${c.name} at ${vp}: "${w.text}" centres at ${w.centre.toFixed(1)}, the picture at ${m.picture.toFixed(1)}`,
          ).toBeLessThanOrEqual(1);
        }
        await page.locator(c.img).first().scrollIntoViewIfNeeded();
        await page.screenshot({ path: info.outputPath(`0377-${vp}-${c.name.replace(/\W+/g, "-")}.png`) });
      });
    }
  }
});
