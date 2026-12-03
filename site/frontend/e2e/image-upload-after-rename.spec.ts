/**
 * Uploading through the image picker still works after the page is renamed in the same
 * session (BACKLOG-0028, v0.9.95).
 *
 * The editor layout builds the picker's upload config (`imageUpload`) in a useMemo. Its
 * dependency list used to name `page.slug`, which the memo never read; 0232 dropped it,
 * keeping `page.id` — the one value the upload actually sends. What must hold is the product
 * behaviour on the path where the two diverge: rename (the slug changes under a mounted
 * editor), then upload. The upload must succeed, be reported as done, and be attributed to
 * THIS page by id.
 *
 * The rename is the real UI flow (Page tab → Rename → confirm), which also creates the
 * automatic 301, so each run uses a fresh slug and deletes its page at the end.
 */
import { test, expect } from "@playwright/test";

const PNG_2X2 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGM8UaHBwMDAxAAGABGqAWwlOJ85AAAAAElFTkSuQmCC",
  "base64",
);

test("an upload after a rename succeeds and is attached to the renamed page", async ({ page }) => {
  test.setTimeout(90000);
  const stamp = Date.now();
  const before = `e2e-rename-a-${stamp}`;
  const after = `e2e-rename-b-${stamp}`;

  const created = await page.request.post("/api/pages", {
    data: { slug: before, title: "E2E Rename Upload", html: "", js: "", scss: "", nav_area: "private" },
  });
  expect(created.status(), await created.text()).toBe(201);
  const pageId = (await created.json()).id as string;

  try {
    await page.goto("/");
    await page.evaluate(() => window.sessionStorage.clear());

    // Rename through the Page tab's confirmation panel.
    await page.goto(`/workbench/${before}`);
    await page.getByRole("button", { name: "Rename", exact: true }).first().click();
    const panel = page.getByRole("dialog", { name: /rename/i });
    await expect(panel).toBeVisible();
    await panel.getByRole("textbox", { name: /new slug/i }).fill(after);
    await panel.getByRole("button", { name: "Rename", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/workbench/${after}(/|$|\\?)`), { timeout: 15000 });

    // Same session, no reload: go to the Images library via the editor's own tabs.
    await page.getByRole("link", { name: "Images", exact: true }).first().click();
    await expect(page).toHaveURL(new RegExp(`/workbench/${after}/media`));
    await page.getByRole("link", { name: "Images", exact: true }).last().click();
    await expect(page).toHaveURL(new RegExp(`/workbench/${after}/media/images`));

    await page.getByRole("button", { name: "Add images to library" }).click();
    // The picker opens on "Select" (the library); new files go in through its "Upload" tab.
    await page.getByRole("tablist", { name: "Image source" }).getByRole("tab", { name: "Upload" }).click();
    await expect(page.locator("#tlr-picker-multi")).toBeAttached();
    const fileName = `e2e-rename-upload-${stamp}.png`;
    const uploaded = page.waitForResponse(
      (r) => r.url().endsWith("/media-upload") && r.request().method() === "POST",
    );
    await page.locator("#tlr-picker-multi").setInputFiles({ name: fileName, mimeType: "image/png", buffer: PNG_2X2 });

    const res = await uploaded;
    expect(res.status(), await res.text()).toBe(200);
    const body = (await res.json()) as { error: string | null; media: { id: string } | null };
    expect(body.error).toBeNull();
    expect(body.media?.id).toBeTruthy();
    // Attributed by id, read back from the server: the new image is ON this page (the
    // upload sends page.id; a stale or wrong id would attach it elsewhere or 404).
    const onPage = await page.request.get(`/api/media/by-page/${pageId}`);
    expect(onPage.status(), await onPage.text()).toBe(200);
    expect(((await onPage.json()) as { id: string }[]).map((m) => m.id)).toContain(body.media?.id);

    // Reported as done in the picker (✓ + the file name), not as a skipped file.
    await expect(page.getByText(fileName)).toBeVisible();
  } finally {
    await page.request.delete(`/api/pages/${after}`);
    await page.request.delete(`/api/pages/${before}`);
  }
});
