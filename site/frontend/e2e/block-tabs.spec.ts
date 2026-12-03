import { expect, test } from "@playwright/test";
import { expectOk } from "./expect-response";

// BACKLOG-0349: the New Panel's four tabs (John's groups, 2026-10-22). AC-2 the tabs and Back,
// AC-4 the tablist and its keys, AC-6 every tab fits the panel without scrolling.
const SLUG = "e2e-block-tabs";

test.beforeAll(async ({ request }) => {
  const existing = await request.get(`/api/pages/${SLUG}?preview=1`);
  if (existing.status() === 404) {
    await expectOk(
      await request.post("/api/pages", {
        data: { slug: SLUG, title: "Block tabs", html: "", js: "", scss: "", nav_area: "private" },
      }),
      "seed",
    );
  }
});

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`at ${viewport.width}: four tabs, each fits, Text first`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto(`/workbench/${SLUG}/content`);
    await page.getByRole("button", { name: /\+\s*panel/i }).first().click();
    const panel = page.locator("dialog[open]");
    const tabs = panel.getByRole("tab");
    await expect(tabs).toHaveText(["Text", "Media", "Audience", "Code"]);
    await expect(tabs.first()).toHaveAttribute("aria-selected", "true");
    for (const name of ["Text", "Media", "Audience", "Code"]) {
      if (name !== "Text") await panel.getByRole("tab", { name }).click(); // Text is selected
      const count = await panel.getByRole("tabpanel").locator(".tlr-add-choice").count();
      expect(count, name).toBeGreaterThan(0);
      expect(count, name).toBeLessThanOrEqual(5);
      const scrolls = await panel
        .locator(".tlr-add-viewport")
        .locator("xpath=..")
        .evaluate((el) => el.scrollHeight - el.clientHeight);
      expect(scrolls, `${name} scrolls`).toBeLessThanOrEqual(1);
    }
    await expect(panel.getByText("Callout", { exact: true })).toHaveCount(0);
  });
}

test("the keys move the tabs, and Back returns to the tab it came from", async ({ page }) => {
  await page.goto(`/workbench/${SLUG}/content`);
  await page.getByRole("button", { name: /\+\s*panel/i }).first().click();
  const panel = page.locator("dialog[open]");
  const text = panel.getByRole("tab", { name: "Text" });
  await text.focus();
  await page.keyboard.press("ArrowRight");
  const media = panel.getByRole("tab", { name: "Media" });
  await expect(media).toBeFocused();
  await expect(media).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("End");
  await expect(panel.getByRole("tab", { name: "Code" })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(text).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await expect(media).toHaveAttribute("aria-selected", "true");
  await panel.getByRole("button", { name: /^video or gallery/i }).click();
  await panel.getByRole("button", { name: /^back/i }).click();
  await expect(media).toHaveAttribute("aria-selected", "true");
});

// BACKLOG-0506, John 2026-11-23: "Move citations panel to Media, add Facts to Text."
test("Facts sits in Text where Citations was, one click adds it; Citations is under Media", async ({ page }) => {
  await page.goto(`/workbench/${SLUG}/content`);
  await page.getByRole("button", { name: /\+\s*panel/i }).first().click();
  const panel = page.locator("dialog[open]");
  const choices = panel.getByRole("tabpanel").locator(".tlr-add-choice .tlr-add-choice-label");
  await expect(choices).toHaveText(["Section", "Table", "Facts", "Blockquote", "Small print"]);
  await panel.getByRole("tab", { name: "Media" }).click();
  await expect(choices).toHaveText(["Image or Gallery", "Video or Gallery", "Feed", "Citations"]);
  await panel.getByRole("tab", { name: "Text" }).click();
  await panel.locator(".tlr-add-choice", { hasText: "Facts" }).click();
  await expect(page.locator(".tlr-blockstack .tlr-facts-editor")).toHaveCount(1);
});
