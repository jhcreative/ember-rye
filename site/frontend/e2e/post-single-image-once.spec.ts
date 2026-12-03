/**
 * BACKLOG-0254 — a post whose only picture is one it PLACES renders that picture ONCE.
 *
 * The DEMO-01 take published a post with one Section figure and no cover chosen; the post page
 * showed the photograph twice — once as the featured lead (the index card's fallback borrowed it
 * from the body) and once as the figure. The lead image is now the cover the author chose, and
 * nothing else; the index card keeps its fallback. The second test keeps the other half honest:
 * an AUTHORED cover still leads the post.
 *
 * Hermetic: this spec's own post, rewritten at start. Read under ?preview=1 on the signed-in
 * session, so the result does not depend on whether /blog itself is published.
 */
import { test, expect, type APIRequestContext } from "@playwright/test";

const POST = "e2e-single-image-post";
const PNG_2X2 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGM8UaHBwMDAxAAGABGqAWwlOJ85AAAAAElFTkSuQmCC",
  "base64",
);

async function upload(request: APIRequestContext, tag: string): Promise<string> {
  const res = await request.post("/api/media", {
    multipart: {
      file: { name: `${tag}.png`, mimeType: "image/png", buffer: PNG_2X2 },
      name: `${tag}-${Date.now()}.png`,
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  return (await res.json()).id as string;
}

async function writePost(request: APIRequestContext, extra: Record<string, unknown>) {
  const found = await request.get(`/api/pages/blog/${POST}?preview=1`);
  if (!found.ok()) {
    const created = await request.post("/api/pages", {
      data: {
        slug: POST, title: "E2E Single Image", parent_slug: "blog", under_module_pillar: true,
        nav_area: "private", html: "", js: "", scss: "",
      },
    });
    expect(created.status(), await created.text()).toBe(201);
  }
  const put = await request.put(`/api/pages/blog/${POST}`, {
    data: {
      title: "E2E Single Image", html: "", js: "", scss: "", status: "published",
      content_mode: "blocks", thumbnail_media_id: null, hero_media_id: null, ...extra,
    },
  });
  expect(put.status(), await put.text()).toBe(200);
}

test.describe("BACKLOG-0254 — one picture placed, one picture rendered", () => {
  test.beforeEach(async ({ page }) => {
    test.setTimeout(90000);
    const probe = await page.request.get("/api/modules/blog/index");
    test.skip(probe.status() === 404, "blog module not installed on this instance");
  });

  test("a single-image post with no chosen cover shows its photograph once", async ({ page }) => {
    const placed = await upload(page.request, "e2e-single-image");
    await writePost(page.request, {
      blocks: [
        {
          type: "section",
          image: { type: "figure", media_id: placed, alt: "Heather speaking", placement: "float-right" },
          content: [{ type: "p", inlines: [{ text: "One picture, placed once." }] }],
        },
      ],
    });
    await page.goto(`/blog/${POST}?preview=1`);
    await expect(page.locator(".tlr-section-figure-image")).toHaveCount(1);
    await expect(page.locator(".tlr-post-featured-img")).toHaveCount(0);
    await expect(page.locator(`img[src*="${placed}"]`)).toHaveCount(1);
  });

  test("an authored cover still leads the post", async ({ page }) => {
    const cover = await upload(page.request, "e2e-chosen-cover");
    await writePost(page.request, { thumbnail_media_id: cover, blocks: [] });
    await page.goto(`/blog/${POST}?preview=1`);
    await expect(page.locator(`.tlr-post-featured-img[src*="${cover}"]`)).toHaveCount(1);
  });
});
