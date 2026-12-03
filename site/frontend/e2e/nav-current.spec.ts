import { expect, test } from "@playwright/test";

// BACKLOG-0488 done-when 6: the entry for the page you're on goes nowhere, but the same page with a
// fragment is another destination. Only the browser knows the fragment, so the unit test can't see it.
test("a fragment gives the current entry its link back, and losing it takes the link away", async ({
  page,
}) => {
  await page.goto("/");
  const entry = page.locator(".tlr-primary-nav a[data-nav-current]").first();
  await expect(entry).toHaveCount(1);
  await expect(entry).not.toHaveAttribute("href");
  await expect(entry).toHaveAttribute("aria-current", "page");

  await page.evaluate(() => {
    window.location.hash = "somewhere";
  });
  await expect(entry).toHaveAttribute("href", "/");
  await expect(entry).not.toHaveAttribute("aria-disabled");

  await page.evaluate(() => {
    window.location.hash = "";
  });
  await expect(entry).not.toHaveAttribute("href");
  await expect(entry).toHaveAttribute("aria-disabled", "true");
});

test("a query string keeps the entry a link from the first byte", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".tlr-primary-nav a[data-nav-current]").first()).toBeAttached();
  await page.goto("/?utm_source=x");
  await expect(page.locator(".tlr-primary-nav a[data-nav-current]")).toHaveCount(0);
});
