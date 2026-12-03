/**
 * BACKLOG-0252 — two paragraphs in one Section are each addressable BY NAME.
 *
 * BACKLOG-0157 put the section's identity into every entry's accessible name, but two lines of
 * the same kind inside ONE section still shared a name ("Section paragraph — <headline>" twice),
 * so a screen reader announced the same label twice and a locator could only count (`.nth(1)`),
 * which PQ-10 forbids. Now each carries its ordinal within its kind. This spec never counts:
 * it types into the second paragraph by its name and checks where the words landed.
 */
import { test, expect, type APIRequestContext } from "@playwright/test";

const SLUG = "e2e-paragraph-names";

async function freshPage(request: APIRequestContext): Promise<void> {
  const found = await request.get(`/api/pages/${SLUG}?preview=1`);
  if (!found.ok()) {
    const created = await request.post("/api/pages", {
      data: { slug: SLUG, title: "E2E Paragraph Names", html: "", js: "", scss: "", nav_area: "private" },
    });
    expect(created.status(), await created.text()).toBe(201);
  }
  const reset = await request.put(`/api/pages/${SLUG}`, {
    data: { title: "E2E Paragraph Names", html: "", js: "", scss: "", content_mode: "blocks", blocks: [] },
  });
  expect(reset.status(), await reset.text()).toBe(200);
}

test("the second paragraph of a section is named, and typing by name lands there", async ({ page }) => {
  test.setTimeout(90000);
  await freshPage(page.request);
  await page.goto(`/workbench/${SLUG}/content`);
  await page.getByRole("button", { name: /\+\s*panel/i }).first().click();
  await page.getByRole("button", { name: /^section/i }).click();

  const lines = page.locator(".tlr-sec-line-text");
  await expect(lines.first()).toBeVisible();
  await lines.first().click();
  await page.keyboard.type("Two Lines");
  await page.keyboard.press("Enter");
  await page.keyboard.type("First.");
  await page.keyboard.press("Enter");

  const first = page.getByRole("textbox", { name: "Section paragraph 1 — Two Lines", exact: true });
  const second = page.getByRole("textbox", { name: "Section paragraph 2 — Two Lines", exact: true });
  await expect(first).toBeVisible();
  await expect(second).toBeVisible();

  await second.click();
  await page.keyboard.type("Second, addressed by name.");
  await expect(second).toHaveText("Second, addressed by name.");
  await expect(first).toHaveText("First.");
});
