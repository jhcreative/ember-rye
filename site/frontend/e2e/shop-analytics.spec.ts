import { expect, test } from "@playwright/test";

import { settle } from "./workbench-walk";

// BACKLOG-0283d: Shop → Analytics on a cold shop (the default suite holds on empty state, PR #240).
// The bar reads Sellables · Coupons · Shipping & Tax · Orders · Analytics, five, with Page in the
// header (0283a). The view names each source, never blends them, and doesn't scroll sideways on
// a phone. Seeded figures are the opt-in `shop-analytics.shop-data.spec.ts`.

test("the Analytics tab: five tabs, three sections, every source named", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await settle(page, "/workbench/shop/x/analytics");
  const bar = page.getByRole("navigation", { name: "Page sections" });
  await expect(bar.getByRole("link")).toHaveText([
    "Sellables",
    "Coupons",
    "Shipping & Tax",
    "Orders",
    "Analytics",
  ]);
  await expect(bar.getByRole("link", { name: "Analytics" })).toHaveAttribute(
    "aria-current",
    "page",
  );

  await expect(
    page.getByRole("heading", { level: 1, name: "Shop analytics" }),
  ).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Traffic period" }).getByRole("link"),
  ).toHaveCount(3);
  await expect(
    page.getByRole("heading", { name: /Visits · Source: server log/i }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "The shop page" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Product pages" }),
  ).toBeVisible();

  // The funnel: four steps, each saying where its count comes from.
  const funnel = page.getByRole("table", {
    name: /Checkout steps this period/,
  });
  const steps = funnel.getByRole("row");
  await expect(steps).toHaveCount(4);
  await expect(steps.nth(0)).toContainText("Added to cart");
  await expect(steps.nth(0)).toContainText("browser");
  await expect(steps.nth(1)).toContainText("browser");
  await expect(steps.nth(2)).toContainText("orders");
  await expect(steps.nth(3)).toContainText("orders");

  // Products: the Table primitive, sorted by visits.
  await expect(page.locator("table[data-tlr-table]")).toHaveCount(1);
  for (const header of ["Product", "Visits", "Trend", "Time", "Adds", "Sold"])
    await expect(
      page.getByRole("columnheader", { name: header }),
    ).toBeAttached();

  // Two Visits charts, both house Trend blocks; the period switch changes the data in place.
  await expect(page.locator('svg[viewBox="0 0 360 84"]')).toHaveCount(2);
  await page
    .getByRole("navigation", { name: "Traffic period" })
    .getByRole("link", { name: "Today" })
    .click();
  await expect(page).toHaveURL(/[?&]period=today/);
  await expect(
    page.getByRole("heading", { level: 1, name: "Shop analytics" }),
  ).toBeVisible();
});

test("at 390px Shop analytics doesn't scroll sideways and its products table stacks", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await settle(page, "/workbench/shop/x/analytics");
  await expect(
    page.getByRole("heading", { level: 1, name: "Shop analytics" }),
  ).toBeVisible();
  const wide = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1,
  );
  expect(wide, "the page scrolls sideways").toBe(false);
  const stacked = await page
    .locator("table[data-tlr-table]")
    .evaluate((t) => getComputedStyle(t).display === "block");
  expect(stacked, "the products table stacks").toBe(true);
});
