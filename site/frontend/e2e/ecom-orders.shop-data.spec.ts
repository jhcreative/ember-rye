import { readFile } from "node:fs/promises";

import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

import { expectOk } from "./expect-response";
import { settle } from "./workbench-walk";

// BACKLOG-0279, the DATA half (an order on the Table primitive, and the list stacks on a phone),
// rewritten for BACKLOG-0323: the order is a parcel. Since John's 2026-10-03 amendment an order
// opens in the SidePanel, never under its row (`ecom-order-panel.shop-data.spec.ts`). The list shows where it
// goes, every filter is the server's and lives in the URL, Copy address hands a label tool the
// block, the Shipping CSV downloads the view, and every blue text action speaks one voice.
//
// OPT-IN (PR #240, John: "tests should accommodate empty state"; "we don't want seed data to ship
// to prod ever"). A cold instance can't record an order: checkout refuses until an email list is
// connected, and no gate instance has an ESP credential. So this runs only in the opt-in data
// project, on a disposable instance seeded by `tools/clienttest/seed-gate.sh` (traffic log plus
// synthetic orders, docs/runbooks/local-gate.md, Tier 2). The default suite's
// `ecom-admin-tables.spec.ts` holds on the empty shop.
//
// The seed (tools/ecom-fixture/seed_orders.py) writes 73 settled orders, so All is page 1 of 2.
// One order, the OLDEST, carries a city, ZIP and name that exist nowhere else: finding it from
// page 1 proves the search is the server's, not the page's.

const ORDERS = "/workbench/shop/x/orders";
const API = "/api/modules/ecom/orders";
const UNIQUE = {
  name: "Marisol Quintero-Vance",
  city: "Zzyzx",
  zip: "92309",
};
const LINK_BLUE = "rgb(0, 102, 204)";

interface ApiOrder {
  id: string;
  number: string;
  created_at: string;
}

async function apiOrders(
  request: APIRequestContext,
  query: string,
): Promise<{ items: ApiOrder[]; total: number }> {
  const res = await request.get(`${API}?${query}`);
  await expectOk(res, "could not read the orders");
  return (await res.json()) as { items: ApiOrder[]; total: number };
}

async function seeded(request: APIRequestContext): Promise<void> {
  const all = await apiOrders(request, "page=1&page_size=50");
  expect(
    all.total,
    "60+ settled orders — seed the instance with tools/clienttest/seed-gate.sh (Tier 2)",
  ).toBeGreaterThan(50);
  const unique = await apiOrders(request, `q=${UNIQUE.city}`);
  expect(unique.total, "the seed's unique oldest order").toBe(1);
}

// The URL is the view, written by React Router in a transition after the event that asked for
// it, so a read of `page.url()` straight after a click or an Enter can see the URL before it.
// Every URL assertion here polls.
function param(page: Page, key: string): () => string | null {
  return () => new URL(page.url()).searchParams.get(key);
}

function table(page: Page) {
  return page.locator("table[data-tlr-table]");
}

function hint(page: Page) {
  return page.getByText(/^\d+ orders?( · page \d+ of \d+)?$/);
}

async function search(page: Page, q: string) {
  const box = page.getByRole("searchbox", { name: "Search orders" });
  await box.fill(q);
  await box.press("Enter");
  await page.waitForLoadState("networkidle");
}

async function chooseState(page: Page, label: string) {
  await page
    .getByRole("radiogroup", { name: "Order state" })
    .getByRole("radio", { name: label })
    .click();
  await page.waitForLoadState("networkidle");
}

async function openFirst(page: Page) {
  await table(page)
    .getByRole("button", { name: /^[0-9A-F]{8}/ })
    .first()
    .click();
  const detail = page.getByRole("dialog", { name: /^Order [0-9A-F]{8}$/ });
  await expect(detail).toBeVisible();
  return detail;
}

async function listStacked(page: Page): Promise<boolean> {
  return table(page)
    .first()
    .evaluate((t) => getComputedStyle(t).display === "block");
}

function localDay(daysAgo: number): string {
  const d = new Date(Date.now() - daysAgo * 86_400_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

test.describe("BACKLOG-0323: the order history (seeded)", () => {
  test.beforeAll(async ({ request }) => {
    await seeded(request);
  });

  test("AC-19: every filter is the server's, lives in the URL, and Back and reload hold it", async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await settle(page, ORDERS);
    const clear = page.getByRole("button", { name: "Clear Filters" });
    await expect(clear, "the default view has nothing to clear").toHaveCount(0);

    await chooseState(page, "All");
    await expect(page).toHaveURL(/[?&]state=all\b/);
    await expect(hint(page)).toContainText(/ · page 1 of 2$/);
    await expect(clear).toBeVisible();
    await expect(
      table(page).getByText(UNIQUE.name),
      "the unique order sorts onto page 2",
    ).toHaveCount(0);

    const unique = (await apiOrders(request, `q=${UNIQUE.city}`)).items[0];
    for (const q of [
      UNIQUE.city,
      UNIQUE.zip,
      UNIQUE.name,
      unique.number.slice(0, 6),
    ]) {
      await search(page, q);
      await expect.poll(param(page, "q"), q).toBe(q);
      await expect(hint(page), q).toHaveText("1 order");
      await expect(
        table(page).getByRole("button", { name: unique.number }),
        q,
      ).toBeVisible();
    }

    // Back restores the previous view; reload keeps the current one.
    await page.goBack();
    await page.waitForLoadState("networkidle");
    await expect.poll(param(page, "q")).toBe(UNIQUE.name);
    await expect(
      page.getByRole("searchbox", { name: "Search orders" }),
    ).toHaveValue(UNIQUE.name);
    await expect(hint(page)).toHaveText("1 order");
    await page.reload();
    await page.waitForLoadState("networkidle");
    await expect(hint(page)).toHaveText("1 order");

    // From / To narrow the total.
    await search(page, "");
    await expect(hint(page)).toContainText(/ · page 1 of 2$/);
    const everything = (await apiOrders(request, "page=1&page_size=1")).total;
    await page.getByLabel("From", { exact: true }).fill(localDay(7));
    await page.waitForLoadState("networkidle");
    await expect.poll(param(page, "from")).toBe(localDay(7));
    const shown = async () =>
      Number(((await hint(page).textContent()) ?? "").match(/^\d+/)?.[0]);
    await expect.poll(shown, "From narrows the total").toBeLessThan(everything);
    expect(await shown(), "From narrows the total").toBeGreaterThan(0);
    // A To before From never reaches the server backwards: From follows it.
    await page.getByLabel("To", { exact: true }).fill(localDay(8));
    await page.waitForLoadState("networkidle");
    await expect
      .poll(async () => [param(page, "from")(), param(page, "to")()])
      .toEqual([localDay(8), localDay(8)]);
    await expect(page.getByText(/Couldn't load/)).toHaveCount(0);

    // Clear Filters restores To ship and goes away.
    await clear.click();
    await page.waitForLoadState("networkidle");
    for (const key of ["state", "q", "from", "to"])
      await expect.poll(param(page, key), key).toBeNull();
    await expect(
      page.getByRole("radio", { name: "To ship", checked: true }),
    ).toBeVisible();
    await expect(clear).toHaveCount(0);
  });

  test("AC-20: the columns, the parcel, the receipt badge, and To ship oldest first", async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await settle(page, ORDERS);
    // textContent, not innerText: the Table primitive sets its headers in uppercase with CSS,
    // and innerText reports the transformed glyphs, not the words the column is named by.
    const headers = await table(page)
      .getByRole("columnheader")
      .allTextContents();
    expect(headers.map((h) => h.trim()).filter(Boolean)).toEqual([
      "Order",
      "Placed",
      "Email",
      "Ship to",
      "Items",
      "Total",
      "State",
    ]);
    const toShip = await apiOrders(request, "state=paid&page=1&page_size=50");
    const placed = toShip.items.map((o) => Date.parse(o.created_at));
    expect(placed, "the API's To ship is oldest first").toEqual(
      [...placed].sort((a, b) => a - b),
    );
    await expect(
      table(page).locator("tbody tr").first(),
      "the first row is the oldest order to ship",
    ).toContainText(toShip.items[0].number);

    await search(page, "Lena Hart");
    await expect(table(page)).toContainText("Lena Hart · Northampton, MA");
    await search(page, "Ivy Chen");
    await expect(table(page).locator("tbody tr").first()).toContainText(
      "Receipt failed",
    );
    // Sent once, then a resend failed: the error ranks first (Q-P5), on a shipped order.
    await chooseState(page, "All");
    await search(page, "Noah Kim");
    await expect(table(page).locator("tbody tr").first()).toContainText(
      "Receipt failed",
    );
  });

  test("AC-21: one blue-link voice, centred on its row, no brand paint, 24×24 targets", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // Off the default view, so Clear Filters is on screen; page 1 of 2, so the pager is too;
    // and a recent order with a parcel, so Copy address is too.
    await settle(page, `${ORDERS}?state=all`);
    await table(page)
      .getByRole("row")
      .filter({ hasText: "Tess Moreau" })
      .getByRole("button", { name: /^[0-9A-F]{8}/ })
      .click();
    await expect(page.getByRole("dialog", { name: /^Order / })).toBeVisible();

    const findings = await page.evaluate((blue) => {
      const out: string[] = [];
      const centre = (r: DOMRect) => r.top + r.height / 2;
      const actions = [
        ...document.querySelectorAll<HTMLElement>("[data-tlr-text-action]"),
      ].filter((el) => !(el as HTMLButtonElement).disabled);
      // Clear Filters, Shipping CSV, Books CSV, Next, and in the panel Copy order, Record refund,
      // Resend receipt, Copy address, Copy email.
      if (actions.length < 9) out.push(`only ${actions.length} text actions`);
      for (const el of actions) {
        const name = el.textContent?.trim() ?? "?";
        const cs = getComputedStyle(el);
        if (!cs.fontFamily.includes("Roboto Condensed"))
          out.push(`${name}: font ${cs.fontFamily}`);
        if (cs.fontWeight !== "400")
          out.push(`${name}: weight ${cs.fontWeight}`);
        if (cs.fontSize !== "15px") out.push(`${name}: size ${cs.fontSize}`);
        if (cs.color !== blue) out.push(`${name}: colour ${cs.color}`);
        const box = el.getBoundingClientRect();
        const row = el.closest<HTMLElement>("[data-tlr-control-row]");
        if (!row) {
          out.push(`${name}: not on a control row`);
          continue;
        }
        // The row's control box: a field, the state control or a solid button on the same line;
        // a row of text actions alone centres on the row itself.
        const controls = [
          ...row.querySelectorAll<HTMLElement>(
            "input, [role=radiogroup], button:not([data-tlr-text-action])",
          ),
        ]
          .map((c) => c.getBoundingClientRect())
          .filter((r) => r.bottom > box.top && r.top < box.bottom);
        const target = controls.length
          ? centre(controls[0])
          : centre(row.getBoundingClientRect());
        if (Math.abs(centre(box) - target) > 1)
          out.push(`${name}: centre ${centre(box)} vs row ${target}`);
        const hit = getComputedStyle(el, "::after");
        const w = Math.max(box.width, parseFloat(hit.minWidth) || 0);
        const h = Math.max(box.height, parseFloat(hit.minHeight) || 0);
        if (w < 24 || h < 24) out.push(`${name}: hit ${w}×${h}`);
      }
      const selected = document.querySelector<HTMLElement>(
        '[role=radiogroup] [role=radio][aria-checked="true"]',
      );
      const bg = selected ? getComputedStyle(selected).backgroundColor : "none";
      const [r, g, b] = (bg.match(/\d+/g) ?? []).map(Number);
      if (!(r === g && g === b)) out.push(`selected segment paints ${bg}`);
      return out;
    }, LINK_BLUE);
    expect(findings).toEqual([]);
  });

  test("AC-22: Copy address puts the block on the clipboard, and says so when it can't", async ({
    page,
    browser,
  }) => {
    await page
      .context()
      .grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.setViewportSize({ width: 1440, height: 900 });
    await settle(page, `${ORDERS}?q=Lena+Hart`);
    const detail = await openFirst(page);
    const shown = (
      await detail.locator("[data-tlr-order-ship-to] p").innerText()
    ).trim();
    expect(shown).toMatch(/^Lena Hart\n5 Main Street\nNorthampton, MA 01060/);
    await detail.getByRole("button", { name: "Copy address" }).click();
    await expect(page.getByText("Address copied.")).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      shown,
    );

    const refused = await browser.newPage({
      baseURL: test.info().project.use.baseURL,
      storageState: "e2e/.auth/admin.json",
      viewport: { width: 1440, height: 900 },
    });
    await refused.addInitScript(() => {
      Object.defineProperty(navigator.clipboard, "writeText", {
        value: () => Promise.reject(new Error("denied")),
      });
    });
    await settle(refused, `${ORDERS}?q=Lena+Hart`);
    const again = await openFirst(refused);
    await again.getByRole("button", { name: "Copy address" }).click();
    await expect(
      refused.getByText(
        /^Couldn't copy\. The address is selected, so press (⌘C|Ctrl\+C)\.$/,
      ),
    ).toBeVisible();
    const selected = await refused.evaluate(
      () => window.getSelection()?.toString() ?? "",
    );
    expect(selected.trim()).toBe(shown);
    await refused.close();
  });

  test("AC-23: the Shipping CSV downloads the view, under the view's name, BOM first", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await settle(page, `${ORDERS}?q=Burlington`);
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("link", { name: "Shipping CSV" }).click(),
    ]);
    const url = new URL(download.url());
    expect(url.pathname).toBe("/api/modules/ecom/orders/shipping.csv");
    expect(url.searchParams.get("state")).toBe("paid");
    expect(url.searchParams.get("q")).toBe("Burlington");
    expect(url.searchParams.get("tz")).toBeTruthy();
    expect(download.suggestedFilename()).toMatch(
      /^orders-to-ship-\d{4}-\d{2}-\d{2}\.csv$/,
    );
    const bytes = await readFile((await download.path())!);
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = bytes.toString("utf8");
    expect(text, "the To ship order in Burlington").toContain("Jonah Weiss");
    expect(text, "the shipped one is another view").not.toContain(
      "Omar Haddad",
    );
  });

  test("AC-24: at 320 with an order open, nothing scrolls sideways and the header wraps", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await settle(page, ORDERS);
    expect(await listStacked(page), "stacked at 320").toBe(true);
    const detail = await openFirst(page);
    // The panel slides in (transform only); measure once it has landed at the screen's edge.
    await expect
      .poll(async () => Math.round((await detail.boundingBox())?.x ?? -1))
      .toBe(0);
    const overflow = await page.evaluate(() => {
      const root = document.scrollingElement!;
      const rows = [
        ...document.querySelectorAll<HTMLElement>("[data-tlr-control-row]"),
      ]
        .map((r) => r.getBoundingClientRect().right)
        .filter((right) => right > window.innerWidth + 0.5);
      return { wide: root.scrollWidth - root.clientWidth, rows };
    });
    expect(overflow.wide, "no sideways scroll").toBeLessThanOrEqual(0);
    expect(overflow.rows, "every control row wraps within the panel").toEqual(
      [],
    );
  });
});
