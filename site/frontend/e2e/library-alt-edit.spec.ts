/**
 * BACKLOG-0251 / 0227 — a library image's alt is editable after upload, and a page that shares
 * that picture describes it with that alt (og:image:alt, twitter:image:alt).
 *
 * Before: upload was the only writer of a picture's description, so an image uploaded without
 * one stayed unlabelled (PATCH answered 405), and a cover placed nowhere else was described by
 * the page title. Driven through the Images tab like an editor would, then read off the public
 * page's head. Hermetic: this spec's own page and a fresh upload with a unique filename.
 */
import { test, expect, type APIRequestContext } from "@playwright/test";

const SLUG = "e2e-library-alt";
const PNG_2X2 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGM8UaHBwMDAxAAGABGqAWwlOJ85AAAAAElFTkSuQmCC",
  "base64",
);

async function provision(request: APIRequestContext, filename: string): Promise<string> {
  const res = await request.post("/api/media", {
    multipart: { file: { name: filename, mimeType: "image/png", buffer: PNG_2X2 }, name: filename },
  });
  expect(res.status(), await res.text()).toBe(201);
  const mediaId = (await res.json()).id as string;
  const found = await request.get(`/api/pages/${SLUG}?preview=1`);
  if (!found.ok()) {
    const created = await request.post("/api/pages", {
      data: { slug: SLUG, title: "E2E Library Alt", html: "", js: "", scss: "", nav_area: "private" },
    });
    expect(created.status(), await created.text()).toBe(201);
  }
  const put = await request.put(`/api/pages/${SLUG}`, {
    data: {
      title: "E2E Library Alt", meta_description: "A page that shares one picture.",
      html: "<p>Body.</p>", js: "", scss: "", status: "published", content_mode: "code",
      thumbnail_media_id: mediaId, hero_media_id: null,
    },
  });
  expect(put.status(), await put.text()).toBe(200);
  return mediaId;
}

test("an alt written in the library describes the page's shared picture", async ({ page }) => {
  test.setTimeout(90000);
  const filename = `e2e-alt-${Date.now()}.png`;
  const mediaId = await provision(page.request, filename);

  // Before: nothing describes it → the title stands in (never an invented description).
  const before = await page.request.get(`/api/pages/${SLUG}?preview=1`);
  expect((await before.json()).share_image_alt).toBeNull();

  await page.goto(`/workbench/${SLUG}/media/images`);
  await page.getByRole("searchbox", { name: "Search images" }).fill(filename);
  const field = page.getByRole("textbox", { name: `Alt text for ${filename}` });
  await expect(field).toBeVisible();
  await field.fill("A flowering hemp top");
  const saved = page.waitForResponse(
    (r) => r.url().endsWith(`/api/media/${mediaId}`) && r.request().method() === "PATCH",
  );
  await page.getByRole("button", { name: "Save" }).first().click();
  expect((await saved).status()).toBe(200);
  await expect(page.getByText("Alt text saved.")).toBeVisible();

  // The library alt is searchable too.
  await page.getByRole("searchbox", { name: "Search images" }).fill("flowering hemp");
  await expect(page.getByRole("textbox", { name: `Alt text for ${filename}` })).toHaveValue(
    "A flowering hemp top",
  );

  // The page's head describes the picture it shares.
  await page.goto(`/${SLUG}?preview=1`);
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute("content", new RegExp(mediaId));
  await expect(page.locator('meta[property="og:image:alt"]')).toHaveAttribute(
    "content",
    "A flowering hemp top",
  );
  await expect(page.locator('meta[name="twitter:image:alt"]')).toHaveAttribute(
    "content",
    "A flowering hemp top",
  );
});
