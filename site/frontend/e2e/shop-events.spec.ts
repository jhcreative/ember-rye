import { expect, test, type APIRequestContext } from "@playwright/test";

// BACKLOG-0283b / ADR-0107: a real product page sends the three browser events Shop analytics
// reads:
//   - `ecom.cart_add {slug}` when an item goes in the cart;
//   - `ecom.checkout_start` when the buyer goes to checkout;
//   - `page_leave {seconds}` when the page ends.
// The server's side (only declared events, exactly their meta) is pinned by
// tests/test_analytics.py. This proves the page actually says them, and that the server takes
// them: the fetch-sent events are read back as 200s, and the beacon one is checked for shape.

const SLUG = "e2e-shop-events";

async function product(request: APIRequestContext): Promise<void> {
  const found = await request.get(`/api/pages/shop/${SLUG}?preview=1`);
  let id = found.ok() ? ((await found.json()).id as string) : undefined;
  if (!id) {
    const created = await request.post("/api/pages", {
      data: {
        slug: SLUG,
        title: "E2E Shop Events",
        parent_slug: "shop",
        under_module_pillar: true,
        nav_area: "private",
        html: "",
        js: "",
        scss: "",
      },
    });
    expect(created.status(), await created.text()).toBe(201);
    id = (await created.json()).id as string;
  }
  const ext = await request.put(`/api/modules/ecom/sellables/${id}`, {
    data: {
      sellable_kind: "physical_good",
      price_cents: 1400,
      currency: "USD",
      inventory_units: 20,
    },
  });
  expect(ext.status(), await ext.text()).toBe(200);
  const pub = await request.put(`/api/pages/shop/${SLUG}`, {
    data: {
      title: "E2E Shop Events",
      status: "published",
      html: "",
      js: "",
      scss: "",
    },
  });
  expect(pub.status(), await pub.text()).toBe(200);
}

type Sent = {
  event_type: string;
  path: string;
  meta?: Record<string, unknown>;
};

test("a product page sends cart_add, checkout_start and page_leave", async ({
  page,
  request,
}) => {
  await product(request);

  // A beacon's body isn't readable from Playwright's request events (it reports a "ping" with
  // no post data), so the page records what it hands to sendBeacon or fetch, before sending.
  await page.addInitScript(() => {
    const w = window as unknown as { __sent: string[] };
    w.__sent = [];
    const beacon = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = (url: string | URL, data?: BodyInit | null) => {
      if (String(url).endsWith("/api/analytics/events") && data instanceof Blob)
        void data.text().then((t) => w.__sent.push(t));
      return beacon(url, data);
    };
  });
  const sent = async (): Promise<Sent[]> =>
    (
      await page.evaluate(
        () => (window as unknown as { __sent: string[] }).__sent,
      )
    ).map((t) => JSON.parse(t) as Sent);
  const statuses: number[] = [];
  page.on("response", (res) => {
    if (res.url().endsWith("/api/analytics/events"))
      statuses.push(res.status());
  });

  await page.goto(`/shop/${SLUG}`);
  await page.evaluate(() => window.localStorage.clear());
  await page.reload();
  await page.locator("[data-tlr-cart-add]").click();
  await expect
    .poll(
      async () =>
        (await sent()).find((e) => e.event_type === "ecom.cart_add")?.meta,
    )
    .toEqual({ slug: SLUG });

  await page.locator("[data-tlr-checkout-start]").click();
  await expect
    .poll(async () =>
      (await sent()).some((e) => e.event_type === "ecom.checkout_start"),
    )
    .toBe(true);

  // The page ends: `pagehide` is what a real leave fires. Dispatched here so the page is still
  // alive to record the beacon it sends.
  await page.evaluate(() =>
    window.dispatchEvent(new PageTransitionEvent("pagehide")),
  );
  await expect
    .poll(async () =>
      (await sent()).find(
        (e) => e.event_type === "page_leave" && e.path === `/shop/${SLUG}`,
      ),
    )
    .toBeTruthy();
  const leave = (await sent()).find(
    (e) => e.event_type === "page_leave" && e.path === `/shop/${SLUG}`,
  )!;
  const seconds = leave.meta?.seconds;
  expect(
    Number.isInteger(seconds) &&
      (seconds as number) >= 0 &&
      (seconds as number) <= 1800,
  ).toBe(true);
  expect(
    Object.keys(leave.meta ?? {}),
    "page_leave carries seconds and nothing else",
  ).toEqual(["seconds"]);

  // The server took every one of them: 200, never a 422.
  await expect.poll(() => statuses.length).toBeGreaterThanOrEqual(4);
  expect(
    statuses.every((c) => c === 200),
    `statuses: ${statuses.join(",")}`,
  ).toBe(true);
});
