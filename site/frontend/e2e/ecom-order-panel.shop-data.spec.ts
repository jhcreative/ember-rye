import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

import { expectOk } from "./expect-response";
import { settle } from "./workbench-walk";

// BACKLOG-0323, John's 2026-10-03 amendment, verbatim: "make each order row clickable so side
// panel opens with all info in readable and copy-pastable. show email address in order table as
// before. side panel should also show note & gift info - improve data and feature now"; "move it
// side panel instead of open/close inline"; "also where is toggle/filter for state changes?"
//
// SEEDED, like every `*.shop-data` spec (tools/clienttest/seed-gate.sh; the opt-in
// `chromium-ledger-data` project). One test SHIPS an order: it takes a filler order the seed made
// for no story (`buyer<n>@example.com`), never a named shape another spec reads.

const ORDERS = "/workbench/shop/x/orders";
const API = "/api/modules/ecom/orders";

interface ApiOrder {
  id: string;
  number: string;
  state: string;
  buyer_email: string;
  buyer_note: string | null;
  is_gift: boolean;
  gift_message: string | null;
  amount_display: string;
}

async function apiOrders(
  request: APIRequestContext,
  query: string,
): Promise<{ items: ApiOrder[]; total: number }> {
  const res = await request.get(`${API}?${query}`);
  await expectOk(res, "could not read the orders");
  return (await res.json()) as { items: ApiOrder[]; total: number };
}

async function giftWithNote(request: APIRequestContext): Promise<ApiOrder> {
  const found = (await apiOrders(request, "gift=1&has_note=1&page_size=200")).items[0];
  expect(found, "the seed's gift with a note (0325 AC-17)").toBeTruthy();
  return found;
}

function table(page: Page) {
  return page.locator("table[data-tlr-table]");
}

function rowOf(page: Page, number: string) {
  return table(page)
    .locator("tbody tr")
    .filter({ has: page.getByRole("button", { name: new RegExp(`^${number}`) }) });
}

function orderParam(page: Page): () => string | null {
  return () => new URL(page.url()).searchParams.get("order");
}

test.describe("BACKLOG-0323 amendment: the order's side panel (seeded)", () => {
  test.beforeAll(async ({ request }) => {
    const toShip = await apiOrders(request, "state=paid&page_size=50");
    expect(
      toShip.total,
      "orders to ship — seed the instance with tools/clienttest/seed-gate.sh",
    ).toBeGreaterThan(5);
    await giftWithNote(request);
  });

  test("the state filter is the first control, above the list, at 1440 and at 320; the Email column shows the buyer", async ({
    page,
    request,
  }) => {
    const first = (await apiOrders(request, "state=paid&page_size=50")).items[0];
    for (const width of [1440, 320]) {
      await page.setViewportSize({ width, height: 800 });
      await settle(page, ORDERS);
      const filter = page.getByRole("radiogroup", { name: "Order state" });
      await expect(filter, `${width}`).toBeVisible();
      const f = (await filter.boundingBox())!;
      const t = (await table(page).boundingBox())!;
      expect(f.y, `${width}: the filter is on screen at load`).toBeGreaterThanOrEqual(0);
      expect(f.y + f.height, `${width}: on screen at load`).toBeLessThanOrEqual(800);
      expect(f.y + f.height, `${width}: above the list`).toBeLessThanOrEqual(t.y);
      // Nothing in the header comes before it.
      const before = await page.evaluate(() => {
        const head = document.querySelector("[data-tlr-orders-controls]")!;
        const radio = head.querySelector("[role=radiogroup]")!;
        return [...head.querySelectorAll("input, button, a, [role=radiogroup]")].findIndex(
          (el) => el === radio || radio.contains(el),
        );
      });
      expect(before, `${width}: the first control in the header`).toBe(0);
      await expect(rowOf(page, first.number).getByText(first.buyer_email)).toBeVisible();
    }
    await page.setViewportSize({ width: 1440, height: 800 });
    const headers = await table(page).getByRole("columnheader").allTextContents();
    expect(headers.map((h) => h.trim()).filter(Boolean)).toEqual([
      "Order",
      "Placed",
      "Email",
      "Ship to",
      "Items",
      "Total",
      "State",
    ]);
  });

  test("a click anywhere on the row opens the panel; the URL carries it; Escape closes and returns focus; Back closes; a deep link opens", async ({
    page,
    request,
  }) => {
    const first = (await apiOrders(request, "state=paid&page_size=50")).items[0];
    await page.setViewportSize({ width: 1440, height: 900 });
    await settle(page, ORDERS);
    const row = rowOf(page, first.number);
    const trigger = row.getByRole("button", { name: new RegExp(`^${first.number}`) });
    const panel = page.getByRole("dialog", { name: `Order ${first.number}` });

    // The row's Email cell, not its button: the whole row is the pointer target.
    await row.getByText(first.buyer_email).click();
    await expect(panel).toBeVisible();
    await expect.poll(orderParam(page)).toBe(first.id);
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expect.poll(orderParam(page)).toBeNull();
    await expect(trigger, "focus returns to the row").toBeFocused();

    // The keyboard door: Enter on the row's button. Back closes the panel.
    await page.keyboard.press("Enter");
    await expect(panel).toBeVisible();
    await expect.poll(orderParam(page)).toBe(first.id);
    await page.goBack();
    await expect(panel).toBeHidden();
    await expect.poll(orderParam(page)).toBeNull();
    await expect(page, "Back left the Orders tab in place").toHaveURL(/\/orders/);

    // A deep link (the merchant's email) opens it; the close button drops it from the URL.
    await settle(page, `${ORDERS}?order=${first.id}`);
    await expect(panel).toBeVisible();
    await panel.getByRole("button", { name: "Close panel" }).click();
    await expect(panel).toBeHidden();
    await expect.poll(orderParam(page)).toBeNull();
    await expect(trigger).toBeFocused();
  });

  test("the panel heads with the state and its actions, then the note, the card, the parcel, the email, the goods and the money", async ({
    page,
    request,
  }) => {
    const order = await giftWithNote(request);
    await page.setViewportSize({ width: 1440, height: 900 });
    await settle(page, `${ORDERS}?state=all&q=${order.number}`);
    await rowOf(page, order.number).getByRole("cell").nth(1).click();
    const panel = page.getByRole("dialog", { name: `Order ${order.number}` });
    await expect(panel).toBeVisible();

    await expect(panel.locator("[data-tlr-order-note]")).toContainText(order.buyer_note!);
    await expect(panel.locator("[data-tlr-order-gift]")).toContainText(order.gift_message!);
    await expect(panel.locator("[data-tlr-order-email]")).toContainText(order.buyer_email);
    await expect(
      panel.locator("[data-tlr-order-email] a"),
      "the email is a mailto link as well",
    ).toHaveAttribute("href", `mailto:${order.buyer_email}`);
    await expect(panel).toContainText(order.amount_display);
    await expect(panel.getByText("To ship", { exact: true })).toBeVisible();
    for (const name of ["Mark shipped", "Record refund", "Resend receipt"])
      await expect(panel.getByRole("button", { name })).toBeVisible();

    const tops: number[] = [];
    for (const sel of [
      "[data-tlr-order-actions]",
      "[data-tlr-order-note]",
      "[data-tlr-order-gift]",
      "[data-tlr-order-ship-to]",
      "[data-tlr-order-email]",
      "[data-tlr-order-items]",
    ])
      tops.push((await panel.locator(sel).boundingBox())!.y);
    expect(tops, "in that order, top to bottom").toEqual([...tops].sort((a, b) => a - b));
    await expect(panel).not.toContainText(/undefined|null|NaN/);
  });

  test("Copy order puts the whole order on the clipboard as plain text", async ({
    page,
    request,
  }) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    const order = await giftWithNote(request);
    await page.setViewportSize({ width: 1440, height: 900 });
    await settle(page, `${ORDERS}?state=all&order=${order.id}`);
    const panel = page.getByRole("dialog", { name: `Order ${order.number}` });
    await expect(panel).toBeVisible();
    await panel.getByRole("button", { name: "Copy order" }).click();
    await expect(page.getByText("Order copied.")).toBeVisible();
    const text = await page.evaluate(() => navigator.clipboard.readText());
    expect(text.split("\n")[0]).toBe(`Order ${order.number} · To ship`);
    expect(text).toMatch(/^Placed: /m);
    expect(text).toContain(`Note from the buyer:\n${order.buyer_note}\n\n`);
    expect(text).toContain(
      `Gift (write a card):\n${order.gift_message}\nLeave prices and the receipt out of the box.\n\n`,
    );
    expect(text).toMatch(/\n\nShip to:\n.+\n/);
    expect(text).toContain(`\n\nEmail: ${order.buyer_email}\n\n`);
    expect(text).toMatch(/\n\nItems:\n\d+ × .+ · \$\d+\.\d\d each · \$\d+\.\d\d/);
    expect(text).toContain(`Total: ${order.amount_display}`);
    expect(text).not.toMatch(/undefined|null|NaN|\[object/);
  });

  test("at 320 the panel is the full width and nothing scrolls sideways", async ({
    page,
    request,
  }) => {
    const order = await giftWithNote(request);
    await page.setViewportSize({ width: 320, height: 800 });
    await settle(page, `${ORDERS}?state=all&q=${order.number}`);
    await rowOf(page, order.number).getByText(order.buyer_email).click();
    const panel = page.getByRole("dialog", { name: `Order ${order.number}` });
    await expect(panel).toBeVisible();
    // The panel slides in (transform only); measure once it has landed at the screen's edge.
    await expect.poll(async () => Math.round((await panel.boundingBox())?.x ?? -1)).toBe(0);
    const box = (await panel.boundingBox())!;
    expect(Math.round(box.width)).toBe(320);
    const overflow = await page.evaluate(() => {
      const root = document.scrollingElement!;
      const dialog = document.querySelector("dialog[open]")!;
      const wide = [...dialog.querySelectorAll<HTMLElement>("*")]
        .filter((el) => el.getBoundingClientRect().right > window.innerWidth + 0.5)
        .map((el) => el.tagName + "." + el.className);
      return { page: root.scrollWidth - root.clientWidth, wide };
    });
    expect(overflow.page, "no sideways scroll").toBeLessThanOrEqual(0);
    expect(overflow.wide, "nothing in the panel runs past the screen").toEqual([]);
  });

  test("Mark shipped from the panel shows the server's Shipped and moves the order out of To ship", async ({
    page,
    request,
  }) => {
    const filler = (await apiOrders(request, "state=paid&page_size=50")).items
      .filter((o) => /^buyer\d+@example\.com$/.test(o.buyer_email))
      .pop();
    expect(filler, "a filler order to ship").toBeTruthy();
    const order = filler!;
    await page.setViewportSize({ width: 1440, height: 900 });
    await settle(page, `${ORDERS}?q=${order.number}`);
    await rowOf(page, order.number).getByText(order.buyer_email).click();
    const panel = page.getByRole("dialog", { name: `Order ${order.number}` });
    await expect(panel).toBeVisible();
    await panel.getByRole("textbox", { name: "Tracking or note" }).fill("E2E 1Z999");
    await panel.getByRole("button", { name: "Mark shipped" }).click();
    await expect(page.getByText(`Order ${order.number} marked shipped.`)).toBeVisible();

    // The panel shows the order the server returned: Shipped, with its tracking, no Mark shipped.
    await expect(panel.locator("[data-tlr-control-row]").first()).toContainText("Shipped");
    await expect(panel).toContainText("Tracking");
    await expect(panel).toContainText("E2E 1Z999");
    await expect(panel.getByRole("button", { name: "Mark shipped" })).toHaveCount(0);
    expect((await request.get(`${API}/${order.id}`).then((r) => r.json())).state).toBe(
      "fulfilled",
    );

    // And the list re-read the server: in To ship it is gone.
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expect(page.getByText("No orders match.")).toBeVisible();
    await expect(rowOf(page, order.number)).toHaveCount(0);
  });
});
