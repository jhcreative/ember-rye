import { expect, test } from "@playwright/test";
import { expectOk } from "./expect-response";

// BACKLOG-0487: a top-level page has a share image control, and says what it shares and why.
const SLUG = "e2e-share-image";

test.beforeAll(async ({ request }) => {
  const existing = await request.get(`/api/pages/${SLUG}?preview=1`);
  if (existing.status() === 404) {
    await expectOk(
      await request.post("/api/pages", {
        data: { slug: SLUG, title: "Share image", html: "", js: "", scss: "", nav_area: "private" },
      }),
      "seed",
    );
  }
});

test("a pillar with no image names what goes out instead", async ({ page }) => {
  await page.goto(`/workbench/${SLUG}/content`);
  await page.getByRole("link", { name: "Page", exact: true }).click();
  await expect(page.locator(".tlr-cover-block").getByText("Share image", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add share image" })).toBeVisible();
  await expect(page.getByText(/Shared links show the site's share image/)).toBeVisible();
});
