/**
 * BACKLOG-0342 — a post's cover can say where it came from.
 *
 * The caption and credit are the picture's own words, written in the library beside its alt
 * (Workbench → Images, "Caption & credit"), and they travel to every post that uses the picture
 * as its cover: a <figcaption> under the cover (caption, then the credit linked to its licence),
 * and `creditText` on the post's JSON-LD `ImageObject`. A picture with neither renders no
 * caption at all, and its JSON-LD `image` stays a bare URL.
 *
 * Hermetic: its own picture, its own post, its own library page. Read under ?preview=1 on the
 * signed-in session, so the result does not depend on whether /blog itself is published.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const POST = "e2e-credited-cover";
const LIBRARY_PAGE = "e2e-library-credit";
const JPG = readFileSync(
  fileURLToPath(new URL("./fixtures/video-cover-1920x1080.jpg", import.meta.url)),
);
const CAPTION = "Cannabis sativa in flower";
const CREDIT = "Photo: Jane Doe, CC BY 4.0";
const LICENCE = "https://creativecommons.org/licenses/by/4.0/";

async function upload(request: APIRequestContext, filename: string): Promise<string> {
  const res = await request.post("/api/media", {
    multipart: { file: { name: filename, mimeType: "image/jpeg", buffer: JPG }, name: filename },
  });
  expect(res.status(), await res.text()).toBe(201);
  return (await res.json()).id as string;
}

async function writePost(request: APIRequestContext, cover: string) {
  const found = await request.get(`/api/pages/blog/${POST}?preview=1`);
  if (!found.ok()) {
    const created = await request.post("/api/pages", {
      data: {
        slug: POST, title: "E2E Credited Cover", parent_slug: "blog", under_module_pillar: true,
        nav_area: "private", html: "", js: "", scss: "",
      },
    });
    expect(created.status(), await created.text()).toBe(201);
  }
  const put = await request.put(`/api/pages/blog/${POST}`, {
    data: {
      title: "E2E Credited Cover", html: "", js: "", scss: "", status: "published",
      content_mode: "blocks", thumbnail_media_id: cover, hero_media_id: null,
      blocks: [{ type: "section", content: [{ type: "p", inlines: [{ text: "The opening line." }] }] }],
    },
  });
  expect(put.status(), await put.text()).toBe(200);
}

async function libraryPage(request: APIRequestContext) {
  const found = await request.get(`/api/pages/${LIBRARY_PAGE}?preview=1`);
  if (found.ok()) return;
  const created = await request.post("/api/pages", {
    data: { slug: LIBRARY_PAGE, title: "E2E Library Credit", html: "", js: "", scss: "", nav_area: "private" },
  });
  expect(created.status(), await created.text()).toBe(201);
}

async function postingImage(page: Page): Promise<unknown> {
  return page.evaluate(() => {
    for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
      const data = JSON.parse(s.textContent || "null");
      for (const node of Array.isArray(data) ? data : [data]) {
        const graph = node?.["@graph"] ?? [node];
        for (const n of graph) if (n?.["@type"] === "BlogPosting") return n.image;
      }
    }
    return undefined;
  });
}

test.describe("BACKLOG-0342 — the cover's caption and credit", () => {
  test.beforeEach(async ({ page }) => {
    test.setTimeout(90000);
    // No skip: the gate's instance always carries the blog (Tier 3, MODULES="blog email ecom"),
    // and a missing module is a failure to see, not a green to count (PQ-5a).
    const probe = await page.request.get("/api/modules/blog/index");
    expect(probe.status(), "the blog module is installed").not.toBe(404);
  });

  test("written in the library, shown under the cover and in the JSON-LD", async ({ page }, info) => {
    const filename = `e2e-credit-${Date.now()}.jpg`;
    const cover = await upload(page.request, filename);
    // A known alt first, so the per-field PATCH is shown to leave it alone (cold review S2).
    const alt = await page.request.patch(`/api/media/${cover}`, { data: { alt: "Hemp in flower" } });
    expect(alt.status(), await alt.text()).toBe(200);
    await writePost(page.request, cover);
    await libraryPage(page.request);

    // Before: no words → no figcaption, and the JSON-LD image is a bare URL.
    await page.goto(`/blog/${POST}?preview=1`);
    await expect(page.locator(".tlr-post-featured-img")).toBeVisible();
    await expect(page.locator(".tlr-post-featured-caption")).toHaveCount(0);
    expect(typeof (await postingImage(page))).toBe("string");

    // The library: fold open "Caption & credit", write the three, Save.
    await page.goto(`/workbench/${LIBRARY_PAGE}/media/images`);
    await page.getByRole("searchbox", { name: "Search images" }).fill(filename);
    const card = page.locator("li", { has: page.getByRole("textbox", { name: `Alt text for ${filename}` }) });
    await card.getByText("Caption & credit").click();
    await card.getByRole("textbox", { name: "Caption", exact: true }).fill(CAPTION);
    await card.getByRole("textbox", { name: "Credit", exact: true }).fill(CREDIT);
    const link = card.getByRole("textbox", { name: "Credit link", exact: true });
    // An unsafe link is refused before Save.
    await link.fill("javascript:alert(1)");
    const save = card.locator(".tlr-media-credit").getByRole("button", { name: "Save" });
    await expect(save).toBeDisabled();
    await link.fill(LICENCE);
    const saved = page.waitForResponse(
      (r) => r.url().endsWith(`/api/media/${cover}`) && r.request().method() === "PATCH",
    );
    await save.click();
    expect((await saved).status()).toBe(200);
    await expect(page.getByText("Caption and credit saved.")).toBeVisible();
    // The alt was not sent, so it was not touched (the PATCH is per field).
    expect((await (await saved).json()).alt).toBe("Hemp in flower");

    // Filtered out and back, the card remounts with what was saved, not the loader's copy (S1).
    const search = page.getByRole("searchbox", { name: "Search images" });
    await search.fill("no-such-image");
    await expect(card).toHaveCount(0);
    await search.fill(filename);
    await expect(card.getByRole("textbox", { name: "Credit", exact: true })).toHaveValue(CREDIT);

    // The post: caption, then the credit linked to its licence, under the picture.
    for (const [name, width, height] of [["desktop", 1280, 900], ["phone", 390, 844]] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(`/blog/${POST}?preview=1`);
      const caption = page.locator(".tlr-post-featured-caption");
      await expect(caption).toContainText(CAPTION);
      const credit = caption.getByRole("link", { name: CREDIT });
      await expect(credit).toHaveAttribute("href", LICENCE);
      await expect(credit).toHaveAttribute("rel", "noopener noreferrer");
      const img = (await page.locator(".tlr-post-featured-img").boundingBox())!;
      const cap = (await caption.boundingBox())!;
      expect(cap.y, `${name}: under the picture`).toBeGreaterThanOrEqual(img.y + img.height - 1);
      if (name === "phone") {
        // The masthead centres in one column, and the opening line is still in the first screen.
        const mid = (b: { x: number; width: number }) => b.x + b.width / 2;
        expect(Math.abs(mid(cap) - mid(img))).toBeLessThanOrEqual(2);
        // PQ-9: the caption does not push the opening text below the phone's first screen.
        const opening = (await page.getByText("The opening line.").boundingBox())!;
        expect(opening.y + opening.height).toBeLessThanOrEqual(height);
      }
      await page.locator(".tlr-post-featured").screenshot({ path: info.outputPath(`0342-${name}.png`) });
    }

    expect(await postingImage(page)).toEqual({
      "@type": "ImageObject",
      url: expect.stringContaining(`/api/media/${cover}`),
      creditText: CREDIT,
    });
  });
});
