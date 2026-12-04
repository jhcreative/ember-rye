import { expect, test } from "@playwright/test";

import { settle } from "./workbench-walk";

// BACKLOG-0283d, seeded (the opt-in data project; tools/clienttest/seed-gate.sh gives the instance
// a /shop traffic series and synthetic orders): the figures are there, the two Visits charts share
// one scale, the only percentage is paid of submitted, and products carry their numbers.

test("seeded: visits drawn on one scale, the funnel's one percentage, products with sales", async ({
  page,
  request,
}) => {
  const api = await request.get("/api/modules/ecom/analytics?period=30d");
  expect(api.ok(), await api.text()).toBe(true);
  const data = (await api.json()) as {
    landing: { total: number };
    products_total: { total: number };
    funnel: { step: string; count: number }[];
    paid_of_submitted_pct: number | null;
    products: {
      slug: string;
      title: string;
      visits: number;
      units_sold: number;
    }[];
  };
  expect(data.landing.total, "the seed gave /shop visits").toBeGreaterThan(0);
  expect(data.products_total.total, "and product-page visits").toBeGreaterThan(
    0,
  );
  const submitted = data.funnel.find((f) => f.step === "submitted")!.count;
  const paid = data.funnel.find((f) => f.step === "paid")!.count;
  expect(submitted, "the seed's orders").toBeGreaterThan(0);
  expect(data.paid_of_submitted_pct).toBe(
    Math.round((paid * 1000) / submitted) / 10,
  );

  await page.setViewportSize({ width: 1440, height: 900 });
  await settle(page, "/workbench/shop/x/analytics?period=30d");
  // One scale: both charts label the same top on their y axis (ADR-0108 `max`).
  const tops = await page
    .locator('svg[viewBox="0 0 360 84"]')
    .evaluateAll((svgs) =>
      svgs.map(
        (svg) =>
          Array.from(svg.querySelectorAll("text")).map((t) => t.textContent)[0],
      ),
    );
  expect(tops).toHaveLength(2);
  expect(tops[0], "the shop page and the product pages share one y scale").toBe(
    tops[1],
  );

  await expect(
    page.getByText(`${data.paid_of_submitted_pct}% of submitted`),
  ).toBeVisible();
  await expect(
    page.getByText(
      /^Not paid: \d+ \(\d+ declined, \d+ left, \d+ still open\)\.$/,
    ),
  ).toBeVisible();

  // A product that sold: its row names it and shows the units, from the orders.
  const sold = data.products.find((p) => p.units_sold > 0)!;
  const row = page
    .locator("table[data-tlr-table] tbody tr")
    .filter({ hasText: sold.title });
  await expect(row).toHaveCount(1);
  await expect(row.getByRole("cell").last()).toHaveText(String(sold.units_sold));
});
