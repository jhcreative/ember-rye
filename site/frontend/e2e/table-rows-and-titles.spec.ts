import { expect, test, type Page } from "@playwright/test";

// BACKLOG-0298 (John, 2026-10-01) — the Table primitive, in every Workbench table: rows 10% taller
// (52 → 57.2px), the primary title 10% smaller and centred on the row by its letters, wrapping when
// it's too long, and every "mono" value (a slug, an address, a fingerprint) one size, 0.9rem.

test.use({ viewport: { width: 1233, height: 800 } }); // John's snap

async function rem(page: Page) {
  return page.evaluate(() =>
    parseFloat(getComputedStyle(document.documentElement).fontSize),
  );
}

/** A table title's geometry against its own row: size, and the glyph box's gaps to the row. */
async function titleInRow(page: Page, text: RegExp | string) {
  const title = page
    .locator("table tbody .tlr-page-title", { hasText: text })
    .first();
  await expect(title).toBeVisible();
  return title.evaluate((el) => {
    const row = el.closest("tr")!.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    return {
      size: parseFloat(getComputedStyle(el).fontSize),
      top: box.top - row.top,
      bottom: row.bottom - box.bottom,
      rowHeight: row.height,
    };
  });
}

test("Pages: a one-line row is 57.2px and the title (beside its thumbnail) is centred by its letters", async ({
  page,
}) => {
  await page.goto("/workbench/content");
  const r = await rem(page);
  const m = await titleInRow(page, "About");
  expect(m.rowHeight).toBeCloseTo(3.25 * 1.1 * r, 0);
  // 0298 took it 10% under the list scale; 0313 (John, 2026-10-02) another 15%.
  expect(m.size).toBeCloseTo(1.2263 * 0.9 * 0.85 * r, 1);
  expect(
    Math.abs(m.top - m.bottom),
    `top gap ${m.top} vs bottom gap ${m.bottom}`,
  ).toBeLessThanOrEqual(1);
});

test("Users: a title alone in its cell is centred the same way", async ({
  page,
}) => {
  await page.goto("/workbench/users");
  const m = await titleInRow(page, /./);
  expect(
    Math.abs(m.top - m.bottom),
    `top gap ${m.top} vs bottom gap ${m.bottom}`,
  ).toBeLessThanOrEqual(1);
});

test("a too-long title wraps, and the table does not scroll sideways", async ({
  page,
}) => {
  await page.goto("/workbench/content");
  const title = page
    .locator("table tbody .tlr-page-title", { hasText: "About" })
    .first();
  await expect(title).toBeVisible();
  // Layout only: the text is lengthened in this browser, never saved.
  const m = await title.evaluate((el) => {
    el.textContent =
      "An unusually long page title that keeps going well past anything the Pages column can hold on one line";
    const lineHeight = parseFloat(getComputedStyle(el).lineHeight);
    const scroller = el.closest("table")!.parentElement!;
    return {
      height: el.getBoundingClientRect().height,
      lineHeight,
      overflow: scroller.scrollWidth - scroller.clientWidth,
    };
  });
  expect(m.height, "more than one line").toBeGreaterThan(m.lineHeight * 1.5);
  expect(m.overflow, "no sideways scroll").toBeLessThanOrEqual(1);
});

test("every mono value in a table is 0.9rem", async ({ page }) => {
  await page.goto("/workbench/content");
  const r = await rem(page);
  const sizes = await page
    .locator("table tbody :is(code, kbd, samp)")
    .evaluateAll((els) =>
      els.map((e) => parseFloat(getComputedStyle(e).fontSize)),
    );
  expect(sizes.length, "the slug column has values").toBeGreaterThan(0);
  for (const s of sizes) expect(s).toBeCloseTo(0.9 * r, 1);
});
