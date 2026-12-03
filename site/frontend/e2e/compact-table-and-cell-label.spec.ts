/**
 * BACKLOG-0376 — a compact content table, a cell label mark, and the desktop row hover.
 *
 * Replaces the RSB hub's INTERIM scoped SCSS (b14a: cells at 0.8125rem, the row header's last
 * `em` restyled as a caption label, the row hover). Measured as computed styles on a real page:
 *
 *   - density: a compact table's cells and headers are $tlr-font-size-sm (13px); the caption keeps
 *     its 17px; a default table keeps 15px. At 1280 and at 375 (the phone stack).
 *   - the label: a `label` run renders as text in the cell, uppercase, on its own line under the
 *     row header's name, in the grid and in the phone card.
 *   - the row hover (John, 2026-10-05): a compact row under a fine pointer at 1024+ is white with
 *     black text; a default table, and a phone, never change.
 *   - the Workbench: Compact and the bubble's Label set both, and they save.
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

import { caretToLineEnd } from "./line-keys";

const RENDER = "e2e-0376-compact";
const EDITOR = "e2e-0376-editor";
const text = (t: string, marks?: string[]) => ({ type: "text", text: t, ...(marks ? { marks } : {}) });

const compact = {
  type: "table",
  caption: "Options at a glance",
  columns: ["Option", "What it may help", "Evidence", "Cost", "Watch for"],
  row_headers: true,
  density: "compact",
  rows: [
    ["Hormone therapy", "Ingest"],
    ["Vaginal estrogen", "Topical"],
    ["Fezolinetant", "Ingest"],
  ].map(([name, route]) => ({
    cells: [
      { inlines: [text(name), text(route, ["label"])] },
      { inlines: [text("Hot flashes, night sweats, sleep")] },
      { inlines: [text("Strong", ["strong"])] },
      { inlines: [text("Prescription; often costly")] },
      { inlines: [text("Liver tests before starting")] },
    ],
  })),
};
const plain = {
  type: "table",
  caption: "A default table",
  columns: ["Option", "Evidence"],
  row_headers: true,
  rows: [{ cells: [{ inlines: [text("CBT")] }, { inlines: [text("Moderate")] }] }],
};

async function putPage(request: APIRequestContext, slug: string, blocks: unknown[]) {
  const existing = await request.get(`/api/pages/${slug}?preview=1`);
  if (existing.status() === 404) {
    const created = await request.post("/api/pages", {
      data: { slug, title: slug, html: "", js: "", scss: "", nav_area: "private" },
    });
    expect(created.ok(), await created.text()).toBeTruthy();
  }
  const put = await request.put(`/api/pages/${slug}`, {
    data: { title: slug, html: "", js: "", scss: "", content_mode: "blocks", blocks, status: "published" },
  });
  expect(put.ok(), await put.text()).toBeTruthy();
}

const style = (page: Page, selector: string, prop: string) =>
  page.locator(selector).first().evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), prop);

/** The row header's name line and its label, as boxes: the label must sit BELOW the name. */
async function nameAndLabel(page: Page) {
  return page.locator(".tlr-ctable--compact tbody th").first().evaluate((th) => {
    const range = document.createRange();
    range.selectNodeContents(th.firstChild!); // the name's text node
    const name = range.getBoundingClientRect();
    const label = th.querySelector(".tlr-cell-label")!.getBoundingClientRect();
    return { nameBottom: name.bottom, labelTop: label.top, labelText: th.querySelector(".tlr-cell-label")!.textContent };
  });
}

test.describe("BACKLOG-0376 — the published table", () => {
  test.beforeAll(async ({ request }) => {
    await putPage(request, RENDER, [compact, plain]);
  });

  for (const [name, vw] of [["desktop", 1280], ["phone", 375]] as const) {
    test(`${name}: compact cells at the small step, the caption kept, a label on its own line`, async ({ page }, info) => {
      await page.setViewportSize({ width: vw, height: 900 });
      await page.goto(`/${RENDER}`);
      expect(await style(page, ".tlr-ctable--compact tbody td", "font-size")).toBe("13px");
      expect(await style(page, ".tlr-ctable--compact tbody th", "font-size")).toBe("13px");
      expect(await style(page, ".tlr-ctable--compact caption", "font-size")).toBe("17px");
      expect(await style(page, ".tlr-ctable:not(.tlr-ctable--compact) tbody td", "font-size")).toBe("15px");
      if (name === "desktop") {
        expect(await style(page, ".tlr-ctable--compact thead th", "font-size")).toBe("13px");
        expect(await style(page, ".tlr-ctable--compact tbody tr", "display")).toBe("table-row");
      } else {
        expect(await style(page, ".tlr-ctable--compact tbody tr", "display")).toBe("block"); // the card
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
      }
      // The label: text in the cell (a machine reads "Ingest"), uppercase, its own line.
      expect(await style(page, ".tlr-cell-label", "text-transform")).toBe("uppercase");
      expect(await style(page, ".tlr-cell-label", "display")).toBe("block");
      const m = await nameAndLabel(page);
      expect(m.labelText).toBe("Ingest");
      expect(m.labelTop).toBeGreaterThanOrEqual(m.nameBottom - 1);
      await expect(page.getByRole("rowheader", { name: "Hormone therapy Ingest" })).toBeVisible();
      await page.locator(".tlr-ctable-wrap").first().screenshot({ path: info.outputPath(`0376-${name}.png`) });
    });
  }

  test("desktop: a compact row on hover is white with black text; a default table does not change", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/${RENDER}`);
    const row = page.locator(".tlr-ctable--compact tbody tr").nth(1);
    const before = await row.locator("td").first().evaluate((el) => getComputedStyle(el).backgroundColor);
    await row.locator("td").nth(1).hover();
    const cells = await row.locator("th, td").evaluateAll((els) =>
      els.map((el) => [getComputedStyle(el).backgroundColor, getComputedStyle(el).color]),
    );
    for (const [bg, fg] of cells) {
      expect(bg).toBe("rgb(255, 255, 255)");
      expect(fg).toBe("rgb(0, 0, 0)");
    }
    expect(before).not.toBe("rgb(255, 255, 255)");
    const plainCell = page.locator(".tlr-ctable:not(.tlr-ctable--compact) tbody td").first();
    const plainBefore = await plainCell.evaluate((el) => getComputedStyle(el).backgroundColor);
    await plainCell.hover();
    expect(await plainCell.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(plainBefore);
  });

  test("phone: no hover state on the cards", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 900 });
    await page.goto(`/${RENDER}`);
    const cell = page.locator(".tlr-ctable--compact tbody td").nth(1);
    const before = await cell.evaluate((el) => getComputedStyle(el).backgroundColor);
    await cell.hover();
    expect(await cell.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(before);
  });
});

test.describe("BACKLOG-0376 — the Workbench sets both", () => {
  test.beforeAll(async ({ request }) => {
    await putPage(request, EDITOR, [
      {
        type: "table",
        caption: "Routes",
        columns: ["Option", "Evidence"],
        row_headers: true,
        rows: [{ cells: [{ inlines: [text("Hormone therapy"), text("Ingest")] }, { inlines: [text("Strong")] }] }],
      },
    ]);
  });

  test("Compact, and Label from the cell's bubble, save and publish", async ({ page }) => {
    await page.goto(`/workbench/${EDITOR}/content`);
    await page.evaluate(() => window.sessionStorage.clear());
    await page.goto(`/workbench/${EDITOR}/content`);
    const compactBox = page.getByRole("checkbox", { name: "Compact" });
    await expect(compactBox).not.toBeChecked();
    await compactBox.focus();
    await page.keyboard.press("Space");
    await expect(compactBox).toBeChecked();

    await page.getByRole("button", { name: /^Edit row 1, Option/ }).focus();
    await page.keyboard.press("Enter");
    const line = page.locator(".tlr-table-editor [data-open] [contenteditable=\"true\"]");
    await expect(line).toBeFocused();
    await caretToLineEnd(page);
    for (let i = 0; i < "Ingest".length; i++) await page.keyboard.press("Shift+ArrowLeft");
    const bubble = page.getByRole("toolbar", { name: /text formatting/i });
    const label = bubble.getByRole("button", { name: "Label" });
    await expect(label).toHaveAttribute("aria-pressed", "false");
    await label.click();
    await expect(label).toHaveAttribute("aria-pressed", "true");
    await expect(line.locator(".tlr-cell-label")).toHaveText("Ingest");

    const putDone = page.waitForResponse(
      (r) => r.request().method() === "PUT" && r.url().includes(`/workbench/${EDITOR}`),
    );
    await page.getByRole("link", { name: "Page", exact: true }).click();
    expect((await putDone).ok()).toBeTruthy();
    const stored = await (await page.request.get(`/api/pages/${EDITOR}?preview=1`)).json();
    const table = stored.blocks.find((b: { type: string }) => b.type === "table");
    expect(table.density).toBe("compact");
    expect(table.rows[0].cells[0].inlines).toEqual([
      { type: "text", text: "Hormone therapy", marks: [], href: null },
      { type: "text", text: "Ingest", marks: ["label"], href: null },
    ]);
    await page.goto(`/${EDITOR}`);
    await expect(page.locator(".tlr-ctable--compact .tlr-cell-label")).toHaveText("Ingest");
  });

  test("a paragraph's bubble offers no Label", async ({ page, request }) => {
    await putPage(request, EDITOR, [
      { type: "section", headline: { type: "h2", inlines: [{ text: "Prose" }] }, content: [{ type: "p", inlines: [text("Words here")] }] },
    ]);
    await page.goto(`/workbench/${EDITOR}/content`);
    await page.evaluate(() => window.sessionStorage.clear());
    await page.goto(`/workbench/${EDITOR}/content`);
    await page.getByText("Words here").click();
    await caretToLineEnd(page);
    await page.keyboard.press("Shift+ArrowLeft");
    const bubble = page.getByRole("toolbar", { name: /text formatting/i });
    await expect(bubble.getByRole("button", { name: "Bold" })).toBeVisible();
    await expect(bubble.getByRole("button", { name: "Label" })).toHaveCount(0);
  });
});
