import { expect, test, type Page } from "@playwright/test";

// BACKLOG-0316: on a page's Images library, filtered to "On this page", +Images uploads with the
// page's id, so the server links each file here at once. The view used to stay unchanged until it
// was re-entered, because "On this page" read only the loader's list. Now this session's uploads
// count as on this page, without a loader revalidation.

const PNG_2X2 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGM8UaHBwMDAxAAGABGqAWwlOJ85AAAAAElFTkSuQmCC",
  "base64",
);

const altFields = (page: Page) => page.getByRole("textbox", { name: /^Alt text for / });
const altFor = (page: Page, filename: string) =>
  page.getByRole("textbox", { name: `Alt text for ${filename}`, exact: true });

test("BACKLOG-0316: images uploaded under \"On this page\" appear there without leaving the view", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const stamp = Date.now();
  const slug = `e2e-on-page-upload-${stamp}`;
  const created = await page.request.post("/api/pages", {
    data: { slug, title: "E2E On Page Upload", html: "", js: "", scss: "", nav_area: "private" },
  });
  expect(created.status(), await created.text()).toBe(201);
  const pageId = (await created.json()).id as string;

  try {
    await page.goto(`/workbench/${slug}/media/images`);
    const show = page.getByRole("radiogroup", { name: "Show" });
    await expect(show.getByRole("radio", { checked: true }), "AC-5: a plain page opens on All").toHaveText("All");
    await show.getByRole("radio", { name: "On this page" }).click();
    await expect(page.getByText("No images on this page yet.")).toBeVisible();

    await page.getByRole("button", { name: "Add images to library" }).click();
    await page.getByRole("tablist", { name: "Image source" }).getByRole("tab", { name: "Upload" }).click();
    const uploaded: string[] = [];
    page.on("response", async (r) => {
      if (r.url().endsWith("/media-upload") && r.request().method() === "POST" && r.ok()) {
        const body = (await r.json()) as { media: { filename: string } | null };
        if (body.media) uploaded.push(body.media.filename);
      }
    });
    await page.locator("#tlr-picker-multi").setInputFiles([
      { name: `on-page-a-${stamp}.png`, mimeType: "image/png", buffer: PNG_2X2 },
      { name: `on-page-b-${stamp}.png`, mimeType: "image/png", buffer: PNG_2X2 },
    ]);
    await expect.poll(() => uploaded.length, { message: "both uploads answered" }).toBe(2);
    await page.getByRole("button", { name: "Cancel", exact: true }).click();

    // AC-1: both cards, in "On this page", without leaving; the empty state is gone.
    await expect(page.getByText("No images on this page yet.")).toHaveCount(0);
    for (const filename of uploaded) await expect(altFor(page, filename)).toBeVisible();
    const byPage = await page.request.get(`/api/media/by-page/${pageId}`);
    const linked = ((await byPage.json()) as { filename: string }[]).map((m) => m.filename);
    expect(linked.sort(), "the server linked both to this page").toEqual([...uploaded].sort());

    // AC-2: under All, unchanged — newest first, at the top.
    await show.getByRole("radio", { name: "All" }).click();
    await expect(altFields(page).nth(0)).toHaveAccessibleName(`Alt text for ${uploaded[1]}`);
    await expect(altFields(page).nth(1)).toHaveAccessibleName(`Alt text for ${uploaded[0]}`);

    // AC-4: leaving and returning, then a reload (the loader's list): each card exactly once.
    const sections = page.getByRole("navigation", { name: "Image sections" });
    await sections.getByRole("link", { name: "Galleries", exact: true }).click();
    await sections.getByRole("link", { name: "Images", exact: true }).click();
    await show.getByRole("radio", { name: "On this page" }).click();
    for (const filename of uploaded) await expect(altFor(page, filename)).toHaveCount(1);
    await page.reload();
    await show.getByRole("radio", { name: "On this page" }).click();
    for (const filename of uploaded) await expect(altFor(page, filename)).toHaveCount(1);
  } finally {
    await page.request.delete(`/api/pages/${slug}`);
  }
});
