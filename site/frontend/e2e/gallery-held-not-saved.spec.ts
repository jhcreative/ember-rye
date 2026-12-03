import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// BACKLOG-0317: a new gallery whose images still need alt is pruned from the save, so nothing about
// it is stored. The form used to answer that PUT with a green "Saved · Undo" and mark the gallery
// clean, and an author who left on that word lost it. Now the save says it's held, the gallery
// stays dirty, and the form's session draft keeps it through leaving the view and a reload (AC-3).
// The truth is read from /api/site-settings, where the registry is stored.

const PNG_2X2 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGM8UaHBwMDAxAAGABGqAWwlOJ85AAAAAElFTkSuQmCC",
  "base64",
);

const toasts = (page: Page) => page.getByRole("region", { name: "Notifications" });

const galleriesPut = (page: Page) =>
  page.waitForResponse(
    (r) => r.request().method() === "PUT" && r.url().includes("/workbench/content/galleries"),
  );

async function stored(request: APIRequestContext, name: string) {
  const s = await (await request.get("/api/site-settings")).json();
  return (s.galleries ?? []).find((g: { name?: string }) => g.name === name) as
    | { items: { alt: string }[] }
    | undefined;
}

async function dropGallery(request: APIRequestContext, name: string) {
  const s = await (await request.get("/api/site-settings")).json();
  const galleries = (s.galleries ?? []).filter((g: { name?: string }) => g.name !== name);
  await request.put("/api/site-settings", { data: { galleries } });
}

test("BACKLOG-0317: a gallery whose images lack alt is held, kept, then saved once the alts are written", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const stamp = Date.now();
  const slug = `e2e-held-gallery-${stamp}`;
  const name = `e2e-held-${stamp}`;
  const title = `Held ${stamp}`;
  const created = await page.request.post("/api/pages", {
    data: { slug, title: "E2E Held Gallery", html: "", js: "", scss: "", nav_area: "private" },
  });
  expect(created.status(), await created.text()).toBe(201);

  try {
    await page.goto(`/workbench/${slug}/media`);
    await page.getByRole("button", { name: "+Gallery", exact: true }).click();
    await page.getByRole("textbox", { name: /^Gallery \d+ name$/ }).first().fill(name);
    await page.getByRole("textbox", { name: "Display title" }).first().fill(title);

    await page.getByRole("button", { name: `Add images to ${title}` }).click();
    await page.getByRole("tablist", { name: "Image source" }).getByRole("tab", { name: "Upload" }).click();
    const uploads = page.waitForResponse(
      (r) => r.url().endsWith("/media-upload") && r.request().method() === "POST",
    );
    await page.locator("#tlr-picker-multi").setInputFiles([
      { name: `held-a-${stamp}.png`, mimeType: "image/png", buffer: PNG_2X2 },
      { name: `held-b-${stamp}.png`, mimeType: "image/png", buffer: PNG_2X2 },
    ]);
    await uploads;
    const heldPut = galleriesPut(page);
    await page.getByRole("button", { name: "Add 2 images" }).click();
    await expect(page.getByRole("button", { name: "Edit image, alt needed" })).toHaveCount(2);
    expect((await heldPut).ok()).toBeTruthy();

    // AC-1: held, not "Saved", and nothing stored.
    const held = `Not saved yet — add alt text to 2 images in ${title}.`;
    await expect(toasts(page)).toContainText(held);
    await expect(toasts(page)).not.toContainText("Saved");
    await expect(toasts(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
    expect(await stored(page.request, name), "nothing about the gallery is stored").toBeUndefined();

    // AC-3: leaving the view and coming back, then a reload, keep the gallery and its picks.
    const sections = page.getByRole("navigation", { name: "Image sections" });
    await sections.getByRole("link", { name: "Images", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/workbench/${slug}/media/images`));
    await sections.getByRole("link", { name: "Galleries", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/workbench/${slug}/media/?$`));
    await expect(page.getByRole("button", { name: "Edit image, alt needed" })).toHaveCount(2);
    await page.reload();
    await expect(page.getByRole("button", { name: "Edit image, alt needed" })).toHaveCount(2);
    await expect(toasts(page)).toContainText(held);
    expect(await stored(page.request, name), "still not stored").toBeUndefined();

    // AC-4: writing both alts completes it; the next save stores it and says "Saved · Undo".
    const alts = [`first alt ${stamp}`, `second alt ${stamp}`];
    for (const alt of alts) {
      await page.getByRole("button", { name: "Edit image, alt needed" }).first().click();
      await page.getByLabel("Alt — describe the image (≠ caption)").fill(alt);
      await page.keyboard.press("Escape");
    }
    await expect
      .poll(async () => (await stored(page.request, name))?.items.map((it) => it.alt), {
        message: "the typed alts are stored",
        timeout: 8_000,
      })
      .toEqual(alts);
    await expect(toasts(page)).toContainText("Saved");
    await expect(toasts(page).getByRole("button", { name: "Undo" })).toBeVisible();
  } finally {
    await dropGallery(page.request, name);
    await page.request.delete(`/api/pages/${slug}`);
  }
});
