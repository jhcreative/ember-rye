import { expect, test, type Page } from "@playwright/test";

import { settle } from "./workbench-walk";

// BACKLOG-0279, on a cold shop: the Orders view's honest empty state, and the payment-script
// Observations on the Table primitive, stacked at 390px.
//
// A cold instance has no orders (checkout needs an email list), so the order rows are the opt-in
// data project's (`ecom-orders.shop-data.spec.ts`). A payment-script observation is made through
// the public report endpoint, which a cold instance accepts, so the Observations list is tested
// here.

async function stacked(page: Page): Promise<boolean> {
  return page
    .locator("table[data-tlr-table]")
    .first()
    .evaluate((t) => getComputedStyle(t).display === "block");
}

async function noSidewaysScroll(page: Page): Promise<boolean> {
  return page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth + 1,
  );
}

// BACKLOG-0323 AC-25: the header's controls render on an empty shop, To ship says so honestly,
// and a search that finds nothing says that instead, with Clear Filters beside the controls.
test("Orders on an empty shop: the honest empty state, the filters and the CSVs, no sideways scroll", async ({
  page,
}) => {
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await settle(page, "/workbench/shop/x/orders");
    const empty = page.getByText("Nothing is waiting to ship.");
    await expect(empty).toBeVisible();
    const filter = page.getByRole("radiogroup", { name: "Order state" });
    await expect(filter.getByRole("radio")).toHaveCount(4);
    // John, 2026-10-03: "where is toggle/filter for state changes?" On screen at load, above
    // the list, at every width.
    const f = (await filter.boundingBox())!;
    expect(f.y, `${width}: the state filter is on screen`).toBeGreaterThanOrEqual(0);
    expect(f.y + f.height, `${width}: above the list`).toBeLessThanOrEqual(
      (await empty.boundingBox())!.y,
    );
    await expect(
      page.getByRole("radio", { name: "To ship", checked: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("searchbox", { name: "Search orders" }),
    ).toBeVisible();
    await expect(page.getByLabel("From", { exact: true })).toBeVisible();
    await expect(page.getByLabel("To", { exact: true })).toBeVisible();
    for (const name of ["Shipping CSV", "Books CSV"])
      await expect(page.getByRole("link", { name })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Clear Filters" }),
      "nothing to clear on the default view",
    ).toHaveCount(0);
    expect(await noSidewaysScroll(page), `${width}: no sideways scroll`).toBe(
      true,
    );
  }

  const box = page.getByRole("searchbox", { name: "Search orders" });
  await box.fill("no-such-order");
  await box.press("Enter");
  await page.waitForLoadState("networkidle");
  await expect(page.getByText("No orders match.")).toBeVisible();
  await expect
    .poll(() => new URL(page.url()).searchParams.get("q"))
    .toBe("no-such-order");
  const clear = page.getByRole("button", { name: "Clear Filters" });
  await expect(clear).toBeVisible();
  await clear.click();
  await page.waitForLoadState("networkidle");
  await expect(page.getByText("Nothing is waiting to ship.")).toBeVisible();
  expect(await noSidewaysScroll(page), "390: no sideways scroll").toBe(true);
});

test("Observations are the Table primitive and stack at 390px", async ({
  page,
  request,
}) => {
  const report = await request.post(
    "/api/modules/ecom/payments/script-report",
    {
      data: { origins: ["https://unlisted.example"] },
    },
  );
  expect(
    report.status(),
    "the payment-script report accepted an observation",
  ).toBe(204);

  await page.setViewportSize({ width: 1440, height: 900 });
  await settle(page, "/workbench/commerce/ecom/payment-scripts");
  const table = page.locator("table[data-tlr-table]");
  await expect(table).toHaveCount(1);
  for (const header of ["Date", "Origin", "Status", "Times seen"])
    await expect(
      table.getByRole("columnheader", { name: header }),
    ).toBeVisible();
  await expect(
    table.getByText("Unauthorised").first(),
    "the unexpected origin is flagged",
  ).toBeVisible();
  expect(await stacked(page), "a grid at 1440").toBe(false);

  await page.setViewportSize({ width: 390, height: 844 });
  await settle(page, "/workbench/commerce/ecom/payment-scripts");
  expect(await stacked(page), "stacked at 390").toBe(true);
  expect(await noSidewaysScroll(page), "no sideways scroll at 390").toBe(true);
});
