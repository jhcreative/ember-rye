/**
 * BACKLOG-0374 — a table cell opens a side panel, natively.
 *
 * Replaces the RSB hub's Code-block mounts and agency-tier script (b14a, v11): the table block
 * itself emits a real <button data-tlr-opens> in the cell and the ALT-03 side-panel mount after
 * the table. Measured on a real page, at 1280 and 375:
 *
 *   - click and Enter open it; the title is the dialog's accessible name; Escape and the close
 *     button return focus to the trigger;
 *   - the phone stack keeps the trigger inside its card, the data-label unchanged;
 *   - a title that wraps on a phone grows the panel header instead of being clipped;
 *   - with JavaScript off the trigger is a link to the note's words, visible under the table;
 *   - a cite inside the panel closes it and lands on the source; the source's ↩ has an anchor
 *     outside every mount (a mount's HTML exists twice: no id inside it);
 *   - the Workbench adds a side panel to a cell, and it saves and publishes.
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const SLUG = "e2e-0374-cell-panel";
const EDITOR = "e2e-0374-editor";
const SHORT = "Fezolinetant";
const LONG = "SSRIs, SNRIs, gabapentin and oxybutynin for hot flashes";
const text = (t: string) => ({ type: "text", text: t });
const cite = (cid: string) => ({ type: "cite", cite_id: cid });

const BLOCKS = [
  {
    type: "table",
    caption: "Options at a glance",
    columns: ["Option", "What it may help", "Watch for"],
    row_headers: true,
    rows: [
      {
        cells: [
          { inlines: [text("Fezolinetant")] },
          { inlines: [text("Hot flashes")] },
          {
            inlines: [text("Liver tests")],
            note: {
              label: "Details",
              title: SHORT,
              content: [
                { type: "p", inlines: [text("A non-hormonal prescription for hot flashes."), cite("src-only-in-note")] },
                { type: "ul", items: [{ type: "li", inlines: [text("Liver tests before starting.")] }] },
              ],
            },
          },
        ],
      },
      {
        cells: [
          { inlines: [text("SSRIs and others")] },
          { inlines: [text("Hot flashes, mood"), cite("src-cell")] },
          {
            inlines: [text("Nausea")],
            note: {
              label: "Details",
              title: LONG,
              content: [{ type: "p", inlines: [text("Low-dose paroxetine is FDA-approved for hot flashes.")] }],
            },
          },
        ],
      },
    ],
  },
  {
    type: "citations",
    title: "Sources",
    citations: [
      { type: "citation", cid: "src-cell", title: "A cell's source", url: "https://example.org/a" },
      { type: "citation", cid: "src-only-in-note", title: "A note's source", url: "https://example.org/b" },
    ],
  },
];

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

/** The page with its panels built (the enhancer marks <html data-tlr-mounted>). */
async function mounted(page: Page) {
  await page.goto(`/${SLUG}`);
  await expect(page.locator("html")).toHaveAttribute("data-tlr-mounted", "");
}

const trigger = (page: Page, title: string) => page.getByRole("button", { name: `Details: ${title}` });

test.describe("BACKLOG-0374 — a cell opens a side panel", () => {
  test.beforeAll(async ({ request }) => {
    await putPage(request, SLUG, BLOCKS);
  });

  for (const [name, vw] of [["desktop", 1280], ["phone", 375]] as const) {
    test(`${name}: click and Enter open it, named by its title; Escape and Close return focus`, async ({ page }, info) => {
      await page.setViewportSize({ width: vw, height: 900 });
      await mounted(page);
      // The words under the table are gone once the panels exist: they live in the panels now.
      await expect(page.locator(".tlr-ctable-notes")).toBeHidden();

      const button = trigger(page, SHORT);
      await expect(button).toBeVisible();
      await button.click();
      const dialog = page.getByRole("dialog", { name: SHORT });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByText("A non-hormonal prescription for hot flashes.")).toBeVisible();
      await page.waitForTimeout(400); // the slide-in, for the screenshot only
      await page.screenshot({ path: info.outputPath(`0374-${name}-open.png`) });
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(button).toBeFocused();

      await button.focus();
      await page.keyboard.press("Enter");
      await expect(dialog).toBeVisible();
      await dialog.getByRole("button", { name: "Close panel" }).click();
      await expect(dialog).toBeHidden();
      await expect(button).toBeFocused();
    });
  }

  test("phone: the trigger stays inside its card; the data-label is unchanged", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 900 });
    await mounted(page);
    const cell = page.locator("tbody tr").first().locator("td").nth(1);
    await expect(cell).toHaveAttribute("data-label", "Watch for");
    expect(await page.locator("tbody tr").first().evaluate((el) => getComputedStyle(el).display)).toBe("block");
    const box = (await cell.boundingBox())!;
    const btn = (await cell.locator("button").boundingBox())!;
    expect(btn.y).toBeGreaterThanOrEqual(box.y);
    expect(btn.y + btn.height).toBeLessThanOrEqual(box.y + box.height + 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  });

  test("a title that wraps on a phone grows the header; one line keeps 45px", async ({ page }, info) => {
    await page.setViewportSize({ width: 375, height: 900 });
    await mounted(page);
    await trigger(page, LONG).click();
    const dialog = page.getByRole("dialog", { name: LONG });
    await expect(dialog).toBeVisible();
    const m = await dialog.evaluate((d) => {
      const header = d.querySelector("header")!.getBoundingClientRect();
      const h2 = d.querySelector("h2")!;
      const title = h2.getBoundingClientRect();
      return {
        header: { top: header.top, bottom: header.bottom, height: header.height },
        title: { top: title.top, bottom: title.bottom },
        lines: Math.round(title.height / parseFloat(getComputedStyle(h2).lineHeight)),
        align: getComputedStyle(h2).textAlign,
      };
    });
    expect(m.lines, "the long title wraps at 375").toBeGreaterThan(1);
    expect(m.header.height).toBeGreaterThan(45);
    expect(m.align, "a wrapped title sets left as one block").toBe("start");
    // Inside the header with air above and below, never clipped at its top.
    expect(m.title.top).toBeGreaterThanOrEqual(m.header.top + 4);
    expect(m.title.bottom).toBeLessThanOrEqual(m.header.bottom - 4);
    await page.waitForTimeout(400); // the slide-in, for the screenshot only
    await page.screenshot({ path: info.outputPath("0374-phone-wrapped-title.png") });
    await page.keyboard.press("Escape");

    await page.setViewportSize({ width: 1280, height: 900 });
    await trigger(page, SHORT).click();
    const short = page.getByRole("dialog", { name: SHORT });
    await expect(short).toBeVisible();
    expect(Math.round((await short.locator("header").boundingBox())!.height)).toBe(45);
  });

  test("a cite in the panel closes it and lands on the source; the source's ↩ has a real anchor", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mounted(page);
    // Exactly one anchor per cited source, none inside a mount or a panel.
    for (const cid of ["src-cell", "src-only-in-note"]) {
      const where = await page.evaluate((id) => {
        const els = document.querySelectorAll(`[id="cite-ref-${id}"]`);
        return {
          count: els.length,
          inMount: els[0]?.closest("[data-tlr-primitive], dialog") != null,
        };
      }, cid);
      expect(where).toEqual({ count: 1, inMount: false });
    }
    await expect(page.locator('a.tlr-cite-back[href="#cite-ref-src-only-in-note"]')).toHaveCount(1);
    await trigger(page, SHORT).click();
    const dialog = page.getByRole("dialog", { name: SHORT });
    await dialog.getByRole("link", { name: "[2]" }).click();
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(/#cite-src-only-in-note$/);
    // L-10 (v1.0.6 review): focus follows the reader to the source, not back to the trigger.
    await expect(page.locator("#cite-src-only-in-note")).toBeFocused();
  });
});

test.describe("L-8 — an authored mount cannot take a note's id", () => {
  const IMPOSTOR = "e2e-0374-impostor";
  test.beforeAll(async ({ request }) => {
    const code = {
      type: "code",
      html:
        `<div data-tlr-primitive="side-panel" data-tlr-id="tlr-note-0-0-2" ` +
        `data-tlr-props='{"title":"Impostor"}'><p>Impostor words</p></div>`,
      js: "",
      scss: "",
    };
    await putPage(request, IMPOSTOR, [code, ...BLOCKS]);
  });

  test("the cell's button opens the note; the authored mount keeps its words visible", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/${IMPOSTOR}`);
    await expect(page.locator("html")).toHaveAttribute("data-tlr-mounted", "");
    // Refused, so its words stay where the author put them (and no panel holds a copy).
    await expect(page.locator('[data-tlr-primitive][data-tlr-id="tlr-note-0-0-2"]', { hasText: "Impostor words" })).toBeVisible();
    await trigger(page, SHORT).click();
    await expect(page.getByRole("dialog", { name: SHORT })).toBeVisible();
    await expect(page.getByRole("dialog", { name: "Impostor" })).toHaveCount(0);
  });
});

test.describe("BACKLOG-0374 — JavaScript off", () => {
  test.use({ javaScriptEnabled: false });

  test("the trigger is a link to the note's words, which render under the table", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/${SLUG}`);
    await expect(page.locator(".tlr-cell-note-trigger").first()).toBeHidden();
    const link = page.getByRole("link", { name: `Details: ${SHORT}` });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", "#tlr-note-0-0-2");
    const note = page.locator("#tlr-note-0-0-2");
    await expect(note.getByText(SHORT, { exact: true })).toBeVisible();
    await expect(note.getByText("A non-hormonal prescription for hot flashes.")).toBeVisible();
  });
});

test.describe("BACKLOG-0374 — the Workbench adds one", () => {
  test.beforeAll(async ({ request }) => {
    await putPage(request, EDITOR, [
      {
        type: "table",
        caption: "Options",
        columns: ["Option", "Watch for"],
        row_headers: true,
        rows: [{ cells: [{ inlines: [text("Fezolinetant")] }, { inlines: [text("Liver tests")] }] }],
      },
    ]);
  });

  test("open a cell, + Side panel, name it, write its body, save, publish", async ({ page }) => {
    await page.goto(`/workbench/${EDITOR}/content`);
    await page.evaluate(() => window.sessionStorage.clear());
    await page.goto(`/workbench/${EDITOR}/content`);
    await page.getByRole("button", { name: /^Edit row 1, Watch for/ }).click();
    const group = page.getByRole("group", { name: "Side panel, row 1, Watch for" });
    await group.getByRole("button", { name: "+ Side panel" }).click();
    // Incomplete until named: held, and said so.
    await expect(page.getByText("give every side panel a label and a title").first()).toBeVisible();
    await group.getByRole("textbox", { name: "Button label" }).fill("Details");
    await group.getByRole("textbox", { name: "Panel title" }).fill("Fezolinetant");
    const body = group.getByRole("group", { name: "Side panel body" }).locator('[contenteditable="true"]').first();
    await body.click();
    await page.keyboard.type("Liver tests before starting.");
    await expect(page.getByRole("button", { name: /^Edit row 1, Watch for/ })).toHaveCount(0); // still open
    const putDone = page.waitForResponse(
      (r) => r.request().method() === "PUT" && r.url().includes(`/workbench/${EDITOR}`),
    );
    await page.getByRole("link", { name: "Page", exact: true }).click();
    expect((await putDone).ok()).toBeTruthy();
    const stored = await (await page.request.get(`/api/pages/${EDITOR}?preview=1`)).json();
    const cell = stored.blocks[0].rows[0].cells[1];
    expect(cell.inlines.map((r: { text: string }) => r.text).join("")).toBe("Liver tests");
    expect(cell.note.label).toBe("Details");
    expect(cell.note.title).toBe("Fezolinetant");
    expect(cell.note.content[0].inlines[0].text).toBe("Liver tests before starting.");
    // T-1 (v1.0.6 review): the Workbench's save stores no defaults, so the rest of the table is
    // still what 1.0.5 reads: no `density` on the table, no `note` on the cell without one.
    expect("density" in stored.blocks[0]).toBe(false);
    expect("note" in stored.blocks[0].rows[0].cells[0]).toBe(false);
    await page.goto(`/${EDITOR}`);
    await expect(page.locator("html")).toHaveAttribute("data-tlr-mounted", "");
    await page.getByRole("button", { name: "Details: Fezolinetant" }).click();
    await expect(page.getByRole("dialog", { name: "Fezolinetant" })).toContainText("Liver tests before starting.");
  });
});
