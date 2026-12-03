import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { blockLines } from "./line-measure";
import { LONG_QUOTE, SHORT_QUOTE } from "./type-fixtures";

// BACKLOG-0510 — the pull-quote's type steps down on a phone, its leading in proportion. Before: 2.25rem at every
// width on a 1.15 line, 1.04 under 640; a 230-character testimonial ran 13 lines at 390 on HRH.
//
//   1. Fluid size: a phone floor, today's 2.25rem on a desktop; one leading ratio at every width.
//   2. `--tlr-quote-measure` holds the words' column, today's width when unset.
//   3. Desktop unmoved (1440: 36px on a 41.4px line, the same lines as before); on a phone the fixed long quote sets
//      fewer lines.

const SLUG = "e2e-0510-quote-type";

async function putPage(
  request: APIRequestContext,
  slug: string,
  title: string,
  blocks: unknown[],
) {
  const existing = await request.get(`/api/pages/${slug}?preview=1`);
  if (existing.status() === 404) {
    const created = await request.post("/api/pages", {
      data: { slug, title, html: "", js: "", scss: "", nav_area: "private" },
    });
    expect(created.ok(), await created.text()).toBeTruthy();
  }
  const put = await request.put(`/api/pages/${slug}`, {
    data: {
      title,
      html: "",
      js: "",
      scss: "",
      content_mode: "blocks",
      blocks,
      status: "published",
    },
  });
  expect(put.ok(), await put.text()).toBeTruthy();
}

async function quoteAt(page: Page, width: number, nth: number) {
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`/${SLUG}`);
  await page.evaluate(() => document.fonts.ready);
  const q = page.locator("blockquote.tlr-quote-text").nth(nth);
  const css = await q.evaluate((el) => {
    const s = getComputedStyle(el);
    return { size: parseFloat(s.fontSize), line: parseFloat(s.lineHeight) };
  });
  return { css, lines: (await blockLines(q)).length };
}

test.describe("BACKLOG-0510 — quote type steps down on a phone", () => {
  test.beforeAll(async ({ request }) => {
    expect(LONG_QUOTE.length).toBe(230);
    await putPage(request, SLUG, "Quote Type Fixture", [
      { type: "blockquote", quote: SHORT_QUOTE, attribution: "A bench note" },
      {
        type: "blockquote",
        quote: LONG_QUOTE,
        attribution: "A client",
        background: "primary",
      },
    ]);
  });

  test("desktop unmoved: 36px on a 41.4px line at 1440, the long quote in the same four lines", async ({
    page,
  }) => {
    const { css, lines } = await quoteAt(page, 1440, 1);
    expect(css.size).toBe(36);
    expect(css.line).toBeCloseTo(41.4, 1);
    expect(lines).toBe(4);
  });

  test("one leading ratio at every width (no mobile-only 1.04), the size fluid from a phone floor", async ({
    page,
  }) => {
    const at: Record<number, { size: number; line: number }> = {};
    for (const w of [320, 390, 768, 1440])
      at[w] = (await quoteAt(page, w, 1)).css;
    for (const w of [320, 390, 768])
      expect(at[w].line / at[w].size).toBeCloseTo(1.15, 2);
    // The floor: still display type on a phone, never body size.
    expect(at[320].size).toBeGreaterThanOrEqual(21);
    expect(at[320].size).toBeLessThan(at[390].size);
    expect(at[390].size).toBeLessThan(at[768].size);
    expect(at[768].size).toBeLessThanOrEqual(at[1440].size);
  });

  test("on a phone the 230-character quote sets fewer lines (13 before at 390)", async ({
    page,
  }) => {
    const at390 = await quoteAt(page, 390, 1);
    expect(at390.lines).toBeLessThanOrEqual(10);
    const at320 = await quoteAt(page, 320, 1);
    expect(at320.lines).toBeLessThanOrEqual(12);
    // No sideways scroll at the narrowest width.
    const sw = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(sw).toBeLessThanOrEqual(320);
  });

  test("--tlr-quote-measure holds the words' column; unset, today's 900px", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/${SLUG}`);
    const inner = page.locator(".tlr-quote-inner").first();
    const pad = await inner.evaluate((el) =>
      parseFloat(getComputedStyle(el).paddingLeft),
    );
    expect(await inner.evaluate((el) => getComputedStyle(el).maxWidth)).toBe(
      `${900 + 2 * pad}px`,
    );
    await page.addStyleTag({
      content: ":root { --tlr-quote-measure: 480px; }",
    });
    expect(await inner.evaluate((el) => getComputedStyle(el).maxWidth)).toBe(
      `${480 + 2 * pad}px`,
    );
  });
});
