import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

import { expectOk } from "./expect-response";
import { settle } from "./workbench-walk";

// BACKLOG-0324 AC-13 — the buyer's note on the Orders surface, against the SEEDED instance
// (`tools/clienttest/seed-gate.sh`, the opt-in `chromium-ledger-data` project; see
// `ecom-orders.shop-data.spec.ts` for why order data is never on a cold gate).
//
// The seed (tools/ecom-fixture/seed_orders.py, 0324 AC-14) writes five settled orders with a note,
// one of them hostile: `<script>alert(1)</script>` on line one and `second line` on line two. It
// must render as those literal characters, on two lines, and add no script to the page.

const ORDERS = "/workbench/shop/x/orders";
const API = "/api/modules/ecom/orders";
const HOSTILE = "<script>alert(1)</script>\nsecond line";

interface ApiOrder {
  id: string;
  number: string;
  buyer_note: string | null;
}

async function noted(
  request: APIRequestContext,
): Promise<{ items: ApiOrder[]; total: number }> {
  const res = await request.get(`${API}?has_note=1&page_size=200`);
  await expectOk(res, "could not read the noted orders");
  return (await res.json()) as { items: ApiOrder[]; total: number };
}

function hint(page: Page) {
  return page.getByText(/^\d+ orders?( · page \d+ of \d+)?$/);
}

test.describe("BACKLOG-0324: the buyer's note on Orders (seeded)", () => {
  test.beforeAll(async ({ request }) => {
    const { items, total } = await noted(request);
    expect(
      total,
      "5+ settled orders with a note — seed the instance with tools/clienttest/seed-gate.sh",
    ).toBeGreaterThanOrEqual(5);
    expect(
      items.filter((o) => o.buyer_note === HOSTILE),
      "the seed's hostile two-line note",
    ).toHaveLength(1);
  });

  test("AC-13: Has a note narrows the list to noted orders, in the URL, and every row wears the Note badge", async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await settle(page, `${ORDERS}?state=all`);
    const all = await hint(page).textContent();

    const box = page.getByRole("checkbox", { name: "Has a note" });
    await expect(box).not.toBeChecked();
    // click, then a retrying assertion, not `check()`: the box is controlled by the URL, which
    // React Router writes in a transition, so `check()`'s immediate read sees the old state.
    await box.click();
    await expect(box).toBeChecked();
    await page.waitForLoadState("networkidle");
    await expect(page).toHaveURL(/[?&]note=1\b/);
    await expect(page).toHaveURL(/[?&]state=all\b/);

    const { total } = await noted(request);
    await expect(hint(page)).toHaveText(
      `${total} ${total === 1 ? "order" : "orders"}`,
    );
    expect(await hint(page).textContent()).not.toBe(all);
    const rows = page.locator("table[data-tlr-table] tbody tr").filter({
      has: page.getByRole("button", { name: /^[0-9A-F]{8}/ }),
    });
    await expect(rows).toHaveCount(total);
    for (const row of await rows.all()) {
      await expect(row.getByText("Note", { exact: true })).toBeVisible();
    }
    // The badge is the flag, never the text: the list is read over a shoulder.
    await expect(page.locator("table[data-tlr-table]")).not.toContainText(
      "second line",
    );

    // The view is the URL: a reload keeps it, and Clear Filters drops it.
    await page.reload();
    await page.waitForLoadState("networkidle");
    await expect(
      page.getByRole("checkbox", { name: "Has a note" }),
    ).toBeChecked();
    await expect(hint(page)).toHaveText(
      `${total} ${total === 1 ? "order" : "orders"}`,
    );
    await page.getByRole("button", { name: "Clear Filters" }).click();
    await page.waitForLoadState("networkidle");
    await expect(page).not.toHaveURL(/[?&]note=/);
    await expect(
      page.getByRole("checkbox", { name: "Has a note" }),
    ).not.toBeChecked();
  });

  test("AC-13: the hostile note reads first in its panel's parcel, as literal text on two lines, and adds no script", async ({
    page,
    request,
  }) => {
    const hostile = (await noted(request)).items.find(
      (o) => o.buyer_note === HOSTILE,
    ) as ApiOrder;
    const dialogs: string[] = [];
    page.on("dialog", (d) => {
      dialogs.push(d.message());
      void d.dismiss();
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await settle(page, `${ORDERS}?state=all&q=${hostile.number}`);
    const orderButton = page.getByRole("button", {
      name: new RegExp(`^${hostile.number}`),
    });
    const row = page
      .locator("table[data-tlr-table] tbody tr")
      .filter({ has: orderButton });
    await expect(row.getByText("Note", { exact: true })).toBeVisible();

    const scriptsBefore = await page.locator("script").count();
    await row
      .getByRole("button", { name: new RegExp(`^${hostile.number}`) })
      .click();
    const detail = page.getByRole("dialog", {
      name: `Order ${hostile.number}`,
    });
    await expect(detail).toBeVisible();

    const block = detail.locator("[data-tlr-order-note]");
    await expect(block).toBeVisible();
    await expect(block).toContainText(/note from the buyer/i);
    // First of the parcel (John, 2026-10-03: the order's state and its actions head the panel,
    // then the packing order): above SHIP TO, the email and the items, on screen.
    const noteTop = (await block.boundingBox())?.y ?? Infinity;
    for (const after of [
      "[data-tlr-order-ship-to]",
      "[data-tlr-order-email]",
      "[data-tlr-order-items]",
    ]) {
      const top = (await detail.locator(after).boundingBox())?.y ?? -1;
      expect(noteTop, after).toBeLessThan(top);
    }

    // The literal characters, as text, and the buyer's line break kept as a rendered line.
    const text = block.locator("p");
    expect(await text.textContent()).toBe(HOSTILE);
    expect(await text.innerText()).toBe(HOSTILE);
    const lines = await text.evaluate((p) => {
      const range = document.createRange();
      range.selectNodeContents(p);
      return new Set([...range.getClientRects()].map((r) => Math.round(r.top)))
        .size;
    });
    expect(lines).toBe(2);
    await expect(text.locator("script, br")).toHaveCount(0);

    expect(await page.locator("script").count()).toBe(scriptsBefore);
    expect(dialogs).toEqual([]);
  });
});
