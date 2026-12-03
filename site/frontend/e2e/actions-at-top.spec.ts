import { expect, test, type Page } from "@playwright/test";

// BACKLOG-0299 / ADR-0105 canon rules 4 and 5 (John, 2026-10-01): a view's add control and its
// Save sit right after its title and stay in view while the page scrolls ("NEVER put these kinds
// of controls at bottom where user may not see at first load"); lists read newest first. Shop →
// Coupons is the reference screen; a module pillar's "Page settings" follows its tabs.

const COUPONS = "/api/modules/ecom/coupons";

type Coupon = Record<string, unknown> & { code: string };

/** Adds the E2E codes to whatever the instance holds (never drops another spec's codes). */
async function seedCoupons(page: Page, baseURL: string, codes: string[]) {
  const headers = { Origin: new URL(baseURL).origin };
  const have = (
    (await (await page.request.get(COUPONS)).json()) as { coupons: Coupon[] }
  ).coupons
    .filter((c) => !c.code.startsWith("E2E"))
    .map(({ uses: _uses, ...rest }) => rest);
  // One PUT per code, oldest first, so their created_at order is the order they were added.
  let list = have;
  for (const code of codes) {
    list = [
      ...list,
      {
        code,
        kind: "percent",
        value: 1000,
        free_shipping: false,
        enabled: true,
      },
    ];
    const res = await page.request.put(COUPONS, {
      data: { coupons: list },
      headers,
    });
    expect(res.status(), await res.text()).toBe(200);
  }
}

async function openCoupons(page: Page) {
  await page.goto("/workbench/shop/module");
  const href = await page
    .getByRole("link", { name: "Coupons", exact: true })
    .getAttribute("href");
  await page.goto(href!);
  await expect(page.getByRole("heading", { name: "Coupons" })).toBeVisible();
}

test("Coupons: +Coupon and Save follow the title, in the first viewport, and stay there on scroll", async ({
  page,
  baseURL,
}) => {
  await seedCoupons(page, baseURL!, [
    "E2EALPHA",
    "E2EBRAVO",
    "E2ECHARLIE",
    "E2EDELTA",
    "E2EECHO",
    "E2EFOXTROT",
  ]);
  await page.setViewportSize({ width: 1233, height: 420 }); // short, so the list must scroll
  await openCoupons(page);
  const title = page.getByRole("heading", { name: "Coupons" });
  const add = page.getByRole("button", { name: "+Coupon" });
  const save = page.getByRole("button", { name: "Save coupons" });

  // On the title's row, right after it, add first then Save.
  const [t, a, s] = [
    await title.boundingBox(),
    await add.boundingBox(),
    await save.boundingBox(),
  ];
  expect(Math.abs(a!.y + a!.height / 2 - (t!.y + t!.height / 2))).toBeLessThan(
    8,
  );
  expect(a!.x).toBeGreaterThan(t!.x + t!.width);
  expect(s!.x).toBeGreaterThan(a!.x + a!.width);
  await expect(add).toBeInViewport();
  await expect(save).toBeInViewport();

  // Scroll every scroller to its end: the controls are still on screen and still on top.
  await page.evaluate(() => {
    for (const el of Array.from(document.querySelectorAll<HTMLElement>("*")))
      if (
        el.scrollHeight > el.clientHeight + 4 &&
        /auto|scroll/.test(getComputedStyle(el).overflowY)
      )
        el.scrollTop = el.scrollHeight;
  });
  await expect(add).toBeInViewport();
  await expect(save).toBeInViewport();
  const top = await add.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return (
      document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === el ||
      el.contains(
        document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2),
      )
    );
  });
  expect(top, "+Coupon is not covered by what scrolled under it").toBe(true);
});

test("Coupons: one coupon a row, the fields line up down the page, newest first", async ({
  page,
  baseURL,
}) => {
  await seedCoupons(page, baseURL!, ["E2EOLD", "E2ENEW"]);
  await openCoupons(page);
  const codes = page.getByRole("textbox", { name: /^Code of / });
  await expect(page.getByRole("textbox", { name: "Code of E2EOLD" })).toBeVisible();
  const values = await codes.evaluateAll((els) =>
    els.map((e) => (e as HTMLInputElement).value),
  );
  expect(values.indexOf("E2ENEW")).toBeLessThan(values.indexOf("E2EOLD"));
  const lefts = await codes.evaluateAll((els) =>
    els.map((e) => Math.round(e.getBoundingClientRect().left)),
  );
  expect(new Set(lefts).size, "every Code field starts at the same x").toBe(1);
  const kinds = page.getByRole("combobox", { name: /^Kind of / });
  const kindLefts = await kinds.evaluateAll((els) =>
    els.map((e) => Math.round(e.getBoundingClientRect().left)),
  );
  expect(new Set(kindLefts).size, "every Kind field starts at the same x").toBe(
    1,
  );

  // A new coupon appears at the top, under the +Coupon that made it.
  await page.getByRole("button", { name: "+Coupon" }).click();
  await expect(codes.first()).toHaveValue("");
});

test("a module pillar's Page settings follows its tabs", async ({ page }) => {
  await page.setViewportSize({ width: 1233, height: 720 });
  await page.goto("/workbench/shop/module");
  const tabs = page
    .getByRole("navigation", { name: "Page sections" })
    .getByRole("link");
  const last = await tabs.last().boundingBox();
  const settings = await page
    .getByRole("link", { name: "Page settings" })
    .boundingBox();
  expect(settings!.x).toBeGreaterThan(last!.x + last!.width);
  expect(
    Math.abs(settings!.y + settings!.height / 2 - (last!.y + last!.height / 2)),
  ).toBeLessThan(10);
});
