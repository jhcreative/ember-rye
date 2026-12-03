import { expect, test, type APIRequestContext } from "@playwright/test";

import { expectOk } from "./expect-response";
import { settle } from "./workbench-walk";

// BACKLOG-0314 AC-3, the OWNER half: on a site with no Resend key, a resend records the fixed
// "not configured" state and the order detail shows the owner's line, never a transport error
// (which quoted the Authorization header, i.e. the key). The buyer half is a unit seam:
// `doneCopy` in checkout-flow.test.ts and the checkout response in test_receipt_secret_0314.py.
//
// The list half (S4 review #1): the row's badge reads "Receipt not set up", not "Receipt failed".
//
// OPT-IN, like ecom-orders.shop-data.spec.ts: needs a seeded order (tools/clienttest/seed-gate.sh,
// local-gate.md Tier 2). A box WITH a key sends the receipt instead (AC-4): then the detail must
// show no receipt notice at all, and that is what this asserts.

const NOT_SET_UP = /Receipts aren't set up/;

async function firstPaid(
  request: APIRequestContext,
): Promise<{ id: string; number: string }> {
  const res = await request.get(
    "/api/modules/ecom/orders?state=paid&page=1&page_size=50",
  );
  await expectOk(res, "could not read the orders");
  const body = (await res.json()) as {
    items: { id: string; number: string }[];
  };
  expect(
    body.items.length,
    "a paid order exists — seed the instance with tools/clienttest/seed-gate.sh (Tier 2)",
  ).toBeGreaterThan(0);
  return body.items[0];
}

test("BACKLOG-0314: with no sending key the owner reads the cause, not a stack", async ({
  page,
  request,
}) => {
  const order = await firstPaid(request);
  const probe = await request.post(
    `/api/modules/ecom/orders/${order.id}/resend-receipt`,
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  if (probe.status() === 200) {
    await settle(page, `/workbench/shop/x/orders?order=${order.id}`);
    const sent = page.getByRole("dialog", { name: `Order ${order.number}` });
    await expect(sent).toBeVisible();
    await expect(sent).not.toContainText(NOT_SET_UP);
    return;
  }
  expect(probe.status()).toBe(502);
  const refusal = await probe.text();
  expect(refusal).toMatch(NOT_SET_UP);
  expect(refusal).not.toMatch(/Bearer|Authorization|Illegal header/);

  // v1.0.2 S4 review #1: the LIST row says it too — "Receipt not set up", never "Receipt failed"
  // (John's F-11 ruling, 0ba60735). Read before the panel opens: the open panel is modal.
  await settle(page, "/workbench/shop/x/orders");
  const row = page.getByRole("row").filter({ hasText: order.number }).first();
  await expect(row).toContainText("Receipt not set up");
  await expect(row).not.toContainText("Receipt failed");

  await settle(page, `/workbench/shop/x/orders?order=${order.id}`);
  const detail = page.getByRole("dialog", { name: `Order ${order.number}` });
  await expect(detail).toBeVisible();
  await expect(
    detail.getByRole("status").filter({ hasText: NOT_SET_UP }),
  ).toBeVisible();
  await expect(detail).not.toContainText(
    /Bearer|Illegal header|could not be sent/,
  );

  await detail.getByRole("button", { name: "Resend receipt" }).click();
  await expect(page.getByText(NOT_SET_UP).first()).toBeVisible();
  await expect(page.locator("body")).not.toContainText(/Bearer|Illegal header/);
});
