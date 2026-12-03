import { expect, test } from "@playwright/test";

// BACKLOG-0415 — the skip link (PQ-6, WCAG 2.4.1). The unit test (skip-link.test.ts) pins the
// markup and its place in the layout; this proves the behaviour in a browser: first Tab lands on
// it, it shows, and Enter moves focus into <main> rather than only scrolling.

test("the first Tab on a public page reaches the skip link, and Enter moves focus into main", async ({
  page,
}) => {
  await page.goto("/");
  const link = page.locator("a.tlr-skip-link");
  await expect(link).toHaveCount(1);

  await page.keyboard.press("Tab");
  await expect(link).toBeFocused();
  const box = await link.boundingBox();
  expect(box && box.width > 1 && box.height > 1).toBe(true); // visible when focused (AC-3)

  await page.keyboard.press("Enter");
  await expect(page.locator("main#tlr-main")).toBeFocused();
});

test("the Workbench renders no skip link (AC-4)", async ({ page }) => {
  await page.goto("/workbench");
  await expect(page.locator("a.tlr-skip-link")).toHaveCount(0);
});
