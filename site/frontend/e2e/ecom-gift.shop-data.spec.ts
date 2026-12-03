import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

import { expectOk } from "./expect-response";
import { settle } from "./workbench-walk";

// BACKLOG-0325 AC-16 — the gift on the Orders surface, against the SEEDED instance
// (`tools/clienttest/seed-gate.sh`, the opt-in `chromium-ledger-data` project; see
// `ecom-orders.shop-data.spec.ts` for why order data is never on a cold gate).
//
// The seed (tools/ecom-fixture/seed_orders.py, 0325 AC-17) writes four settled gifts, each to a
// recipient who is not the buyer: a 6-line card, a card with a note, a fulfilled one and an
// `=`-led card. The owner must see which parcels need a card, what it says, and the instruction
// that keeps the prices out of the box.

const ORDERS = "/workbench/shop/x/orders";
const API = "/api/modules/ecom/orders";
const CAPTION = /^gift — write a card$/i;
const INSTRUCTION = "Leave prices and the receipt out of the box.";

interface ApiOrder {
  id: string;
  number: string;
  buyer_email: string;
  is_gift: boolean;
  gift_message: string | null;
}

async function gifts(
  request: APIRequestContext,
): Promise<{ items: ApiOrder[]; total: number }> {
  const res = await request.get(`${API}?gift=1&page_size=200`);
  await expectOk(res, "could not read the gift orders");
  return (await res.json()) as { items: ApiOrder[]; total: number };
}

async function sixLineCard(request: APIRequestContext): Promise<ApiOrder> {
  const found = (await gifts(request)).items.find(
    (o) => (o.gift_message ?? "").split("\n").length === 6,
  );
  expect(found, "the seed's 6-line card").toBeTruthy();
  return found as ApiOrder;
}

function hint(page: Page) {
  return page.getByText(/^\d+ orders?( · page \d+ of \d+)?$/);
}

test.describe("BACKLOG-0325: the gift on Orders (seeded)", () => {
  test.beforeAll(async ({ request }) => {
    const { items, total } = await gifts(request);
    expect(
      total,
      "4+ settled gift orders — seed the instance with tools/clienttest/seed-gate.sh",
    ).toBeGreaterThanOrEqual(4);
    expect(items.every((o) => o.is_gift)).toBe(true);
    await sixLineCard(request);
  });

  test("AC-16: Gift only narrows the list to gift orders, in the URL, and every row wears the Gift badge", async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await settle(page, `${ORDERS}?state=all`);
    const all = await hint(page).textContent();

    const box = page.getByRole("checkbox", { name: "Gift only" });
    await expect(box).not.toBeChecked();
    // click, then a retrying assertion, not `check()`: the box is controlled by the URL, which
    // React Router writes in a transition, so `check()`'s immediate read sees the old state.
    await box.click();
    await expect(box).toBeChecked();
    await page.waitForLoadState("networkidle");
    await expect(page).toHaveURL(/[?&]gift=1\b/);
    await expect(page).toHaveURL(/[?&]state=all\b/);

    const { total } = await gifts(request);
    await expect(hint(page)).toHaveText(
      `${total} ${total === 1 ? "order" : "orders"}`,
    );
    expect(await hint(page).textContent()).not.toBe(all);
    const rows = page.locator("table[data-tlr-table] tbody tr").filter({
      has: page.getByRole("button", { name: /^[0-9A-F]{8}/ }),
    });
    await expect(rows).toHaveCount(total);
    for (const row of await rows.all()) {
      await expect(row.getByText("Gift", { exact: true })).toBeVisible();
    }
    // The badge is the flag; the card is read in the detail, never over a shoulder in the list.
    await expect(page.locator("table[data-tlr-table]")).not.toContainText(
      "Love always",
    );

    await page.reload();
    await page.waitForLoadState("networkidle");
    await expect(
      page.getByRole("checkbox", { name: "Gift only" }),
    ).toBeChecked();
    await page.getByRole("button", { name: "Clear Filters" }).click();
    await page.waitForLoadState("networkidle");
    await expect(page).not.toHaveURL(/[?&]gift=/);
  });

  test("AC-16: the 6-line card reads before SHIP TO, on six lines, on a card with no shadow, with the instruction and the buyer", async ({
    page,
    request,
  }) => {
    const card = await sixLineCard(request);
    await page.setViewportSize({ width: 1440, height: 900 });
    await settle(page, `${ORDERS}?state=all&gift=1&q=${card.number}`);
    const orderButton = page.getByRole("button", {
      name: new RegExp(`^${card.number}`),
    });
    const row = page
      .locator("table[data-tlr-table] tbody tr")
      .filter({ has: orderButton });
    await expect(row.getByText("Gift", { exact: true })).toBeVisible();
    await orderButton.click();
    const detail = page.getByRole("dialog", { name: `Order ${card.number}` });
    await expect(detail).toBeVisible();

    const panel = detail.locator("[data-tlr-order-gift]");
    await expect(panel).toBeVisible();
    await expect(panel.getByText(CAPTION)).toBeVisible();
    await expect(panel).toContainText(INSTRUCTION);
    const cardTop = (await panel.boundingBox())?.y ?? Infinity;
    const shipTop =
      (await detail.getByText(/^ship to$/i).boundingBox())?.y ?? -1;
    expect(cardTop).toBeLessThan(shipTop);

    // The message as text, its six lines rendered as six lines, and no markup added.
    const text = panel.locator("p").first();
    expect(await text.textContent()).toBe(card.gift_message);
    const lines = await text.evaluate((p) => {
      const range = document.createRange();
      range.selectNodeContents(p);
      return new Set([...range.getClientRects()].map((r) => Math.round(r.top)))
        .size;
    });
    expect(lines).toBe(6);
    await expect(text.locator("br, script")).toHaveCount(0);

    // A card-like panel: hairline, control radius, never a shadow (PQ-17).
    const look = await panel.evaluate((el) => {
      const s = getComputedStyle(el);
      return { shadow: s.boxShadow, border: s.borderTopWidth };
    });
    expect(look.shadow).toBe("none");
    expect(look.border).toBe("1px");

    // SHIP TO is the recipient's; the Email block is the only place the buyer appears.
    await expect(detail.locator("[data-tlr-order-email]")).toContainText(
      card.buyer_email,
    );
  });

  test("AC-16: at 320 the gift's detail has no sideways scroll", async ({
    page,
    request,
  }) => {
    const card = await sixLineCard(request);
    await page.setViewportSize({ width: 320, height: 800 });
    await settle(page, `${ORDERS}?state=all&gift=1&order=${card.id}`);
    const detail = page.getByRole("dialog", { name: `Order ${card.number}` });
    await expect(detail).toBeVisible();
    await expect(detail.locator("[data-tlr-order-gift]")).toBeVisible();
    const wide = await page.evaluate(() => {
      const root = document.scrollingElement!;
      return root.scrollWidth - root.clientWidth;
    });
    expect(wide, "no sideways scroll").toBeLessThanOrEqual(0);
  });
});
