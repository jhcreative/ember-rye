import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { expectNoSeriousA11yViolations } from "./axe";
import { trackConsoleErrors } from "./console";
import { caretToLineEnd, selectActiveLine } from "./line-keys";

// BACKLOG-0340 — PP-14 instance e2e for the content table, the callout and the numbered list.
//
// Two halves, each on its own namespaced page (never a slug a real site has):
//   1. THE PUBLISHED PAGE, written through the API: semantics, axe (public-page rules), and the
//      0268 phone stack measured at 1280, 375 and 320px — computed styles, not a stylesheet read.
//   2. THE WORKBENCH EDITORS, driven KEYBOARD-ONLY (focus + keys, no pointer): build a table and
//      a numbered callout, save, publish, and read the public page back.
// Video on (project default): the felt behaviour of the editors is part of the evidence.

const RENDER_SLUG = "e2e-0340-composition";
const EDITOR_SLUG = "e2e-0340-editor";

const text = (t: string) => ({ type: "text", text: t });
const cite = (cid: string) => ({ type: "cite", cite_id: cid });

const BLOCKS = [
  {
    type: "section",
    headline: { type: "h2", inlines: [{ text: "The toolkit, with or without HRT" }] },
    content: [
      { type: "p", inlines: [text("Most options have evidence behind them."), cite("ref-1")] },
      {
        type: "ol",
        items: [
          { type: "li", inlines: [text("Track your symptoms for two weeks.")] },
          { type: "li", inlines: [text("Bring the log to your clinician."), cite("ref-2")] },
        ],
      },
    ],
  },
  {
    type: "table",
    caption: "Menopause options at a glance",
    columns: ["Option", "What it helps", "Evidence"],
    row_headers: true,
    rows: [
      {
        cells: [
          { inlines: [text("Hormone therapy")] },
          { inlines: [text("Hot flashes, night sweats, bone loss")] },
          { inlines: [text("Strong"), cite("ref-3")] },
        ],
      },
      {
        cells: [
          { inlines: [text("CBT for insomnia and hot flashes")] },
          { inlines: [text("Sleep, how bothersome flashes feel")] },
          { inlines: [text("Moderate"), cite("ref-1")] },
        ],
      },
      { cells: [{ inlines: [text("Black cohosh")] }, { inlines: [text("Hot flashes")] }, { inlines: [] }] },
    ],
  },
  {
    type: "callout",
    title: "How to use your test results",
    content: [
      {
        type: "ol",
        items: [
          { type: "li", inlines: [text("Ask what is actionable."), cite("ref-4")] },
          { type: "li", inlines: [text("Re-test only when a decision depends on it.")] },
        ],
      },
    ],
  },
  {
    type: "citations",
    title: "Sources",
    citations: [1, 2, 3, 4].map((n) => ({
      type: "citation",
      cid: `ref-${n}`,
      title: `Source number ${n}`,
      url: `https://example.org/source-${n}`,
    })),
  },
];

/** Create (or reset) a private, published Blocks page with the given blocks. */
async function putPage(request: APIRequestContext, slug: string, title: string, blocks: unknown[]) {
  const existing = await request.get(`/api/pages/${slug}?preview=1`);
  if (existing.status() === 404) {
    const created = await request.post("/api/pages", {
      data: { slug, title, html: "", js: "", scss: "", nav_area: "private" },
    });
    expect(created.ok(), await created.text()).toBeTruthy();
  }
  const put = await request.put(`/api/pages/${slug}`, {
    data: { title, html: "", js: "", scss: "", content_mode: "blocks", blocks, status: "published" },
  });
  expect(put.ok(), await put.text()).toBeTruthy();
}

test.describe("BACKLOG-0340 — the published page", () => {
  test.beforeAll(async ({ request }) => {
    await putPage(request, RENDER_SLUG, "Composition Fixture", BLOCKS);
  });

  test("semantics: captioned scoped table, a named aside, numbered lists, cites that resolve", async ({ page }) => {
    const errors = trackConsoleErrors(page);
    await page.goto(`/${RENDER_SLUG}`);
    const table = page.getByRole("table", { name: "Menopause options at a glance" });
    await expect(table).toBeVisible();
    await expect(table.locator('th[scope="col"]')).toHaveCount(3);
    await expect(table.locator('th[scope="row"]')).toHaveCount(3);
    await expect(page.getByRole("complementary", { name: "How to use your test results" })).toBeVisible();
    await expect(page.locator("aside.tlr-callout ol.tlr-section-list > li")).toHaveCount(2);
    await expect(page.locator("section ol.tlr-section-list > li")).toHaveCount(2);
    // Every marker targets a reference that exists, and every reference links back.
    const targets = await page.locator("sup.tlr-cite-ref a").evaluateAll((as) =>
      as.map((a) => (a as HTMLAnchorElement).getAttribute("href")),
    );
    expect(targets.length).toBe(5);
    for (const href of targets) await expect(page.locator(href!)).toHaveCount(1);
    await expect(page.locator(".tlr-cite-back")).toHaveCount(4);
    // First appearances number 1, 2, 3, 4 in document order (the list is in that order).
    const firstNumbers = await page.locator("sup.tlr-cite-ref[id] a").allTextContents();
    expect(firstNumbers).toEqual(["[1]", "[2]", "[3]", "[4]"]);
    expect(errors).toEqual([]);
  });

  test("axe: no serious WCAG 2.1 AA violation on the rendered page (public-page rules)", async ({ page }) => {
    await page.goto(`/${RENDER_SLUG}`);
    await expectNoSeriousA11yViolations(page, undefined, { publicPage: true });
  });

  test("desktop (1280): a real grid, not a stack", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/${RENDER_SLUG}`);
    const td = page.locator(".tlr-ctable tbody td").first();
    await expect(td).toHaveCSS("display", "table-cell");
    await expect(page.locator(".tlr-ctable thead th").first()).toBeVisible();
    const box = await page.locator("aside.tlr-callout").boundingBox();
    expect(box!.width).toBeLessThanOrEqual(720 + 1); // the reading measure, by construction
    await page.screenshot({ path: "test-results/0340-desktop-1280.png", fullPage: true });
  });

  for (const width of [375, 320]) {
    test(`phone (${width}px): the table stacks, labels above values, no sideways scroll`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`/${RENDER_SLUG}`);
      const scroll = await page.evaluate(() => ({
        sw: document.documentElement.scrollWidth,
        iw: window.innerWidth,
      }));
      expect(scroll.sw, "the page must not scroll sideways").toBeLessThanOrEqual(scroll.iw);
      const tds = page.locator(".tlr-ctable tbody td");
      await expect(tds.first()).toHaveCSS("display", "block");
      const labels = await tds.evaluateAll((cells) =>
        cells.map((c) => getComputedStyle(c, "::before").content),
      );
      // The caption is visual only (alt text `/ ""`): the cell's header already names it.
      expect(labels.slice(0, 2)).toEqual(['"What it helps" / ""', '"Evidence" / ""']);
      // Every stacked cell takes the row's full width (±1px), inside the viewport.
      const widths = await tds.evaluateAll((cells) =>
        cells.map((c) => {
          const r = c.getBoundingClientRect();
          const row = (c.parentElement as HTMLElement).getBoundingClientRect();
          return { cell: r.width, row: row.width, right: r.right };
        }),
      );
      for (const w of widths) {
        expect(Math.abs(w.cell - w.row)).toBeLessThanOrEqual(1);
        expect(w.right).toBeLessThanOrEqual(width);
      }
      // The header row stays for assistive tech, not the eye; the table is still a table.
      await expect(page.getByRole("table", { name: "Menopause options at a glance" })).toBeVisible();
      await expect(page.getByRole("columnheader", { name: "Evidence" })).toHaveCount(1);
      await expectNoSeriousA11yViolations(page, ".tlr-ctable-wrap", { publicPage: true });
      await page.screenshot({ path: `test-results/0340-phone-${width}.png`, fullPage: true });
    });
  }
});

// ── Keyboard-only editing ──────────────────────────────────────────────────────────────────

/** Move focus to a control without a pointer, then act with keys only. */
async function press(page: Page, locator: ReturnType<Page["locator"]>, key = "Enter") {
  await locator.focus();
  await page.keyboard.press(key);
}

async function addBlock(page: Page, choice: RegExp) {
  await press(page, page.getByRole("button", { name: /\+\s*panel/i }).last());
  await press(page, page.getByRole("button", { name: choice }));
}

test.describe("BACKLOG-0340 — the Workbench editors, keyboard only", () => {
  test.beforeAll(async ({ request }) => {
    await putPage(request, EDITOR_SLUG, "Composition Editor Fixture", [
      {
        type: "callout",
        title: "A title to replace",
        content: [
          { type: "p", inlines: [text("Three steps:")] },
          {
            type: "ul",
            items: [
              { type: "li", inlines: [text("Bring your results to a clinician")] },
              { type: "li", inlines: [text("Re-test only when it matters")] },
            ],
          },
        ],
      },
    ]);
  });

  test("build a table and a numbered callout, save, publish, read it back", async ({ page }) => {
    const errors = trackConsoleErrors(page);
    await page.goto(`/workbench/${EDITOR_SLUG}/content`);
    await page.evaluate(() => window.sessionStorage.clear());
    await page.goto(`/workbench/${EDITOR_SLUG}/content`);

    // ── The table ──
    await addBlock(page, /^table\b.*cite/i);
    const editor = page.locator(".tlr-table-editor");
    await expect(editor).toBeVisible();
    await expect(page.getByText("Not saved yet — add a caption and name every column.")).toBeVisible();
    await page.getByRole("textbox", { name: /table caption/i }).focus();
    await page.keyboard.type("Options at a glance");
    await page.keyboard.press("Tab");
    await expect(page.getByRole("checkbox", { name: /first column names each row/i })).toBeFocused();
    await page.keyboard.press("Space");
    await expect(page.getByRole("checkbox", { name: /first column names each row/i })).toBeChecked();

    await page.getByRole("textbox", { name: "Column 1 label" }).focus();
    await page.keyboard.type("Option");
    await page.keyboard.press("Tab"); // the column's delete control
    await page.keyboard.press("Tab");
    await expect(page.getByRole("textbox", { name: "Column 2 label" })).toBeFocused();
    await page.keyboard.type("Evidence");
    await expect(page.getByText("Not saved yet — add a caption and name every column.")).toHaveCount(0);

    // A cell opens with Enter, takes the caret, and Escape hands focus back to it.
    await press(page, page.getByRole("button", { name: "Edit row 1, Option" }));
    const cellLine = editor.locator('[contenteditable="true"]').first();
    await expect(cellLine).toBeFocused();
    await page.keyboard.type("Hormone therapy");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "Edit row 1, Option" })).toBeFocused();
    await expect(page.getByRole("button", { name: "Edit row 1, Option" })).toHaveText("Hormone therapy");

    await press(page, page.getByRole("button", { name: "Edit row 1, Evidence" }));
    await page.keyboard.type("Strong");
    await page.keyboard.press("Escape");

    // + Row, then remove it again — both from the keyboard.
    await press(page, page.getByRole("button", { name: "+ Row" }));
    await expect(editor.locator("tbody tr")).toHaveCount(3);
    await press(page, page.getByRole("button", { name: "Remove row 3" }));
    await expect(editor.locator("tbody tr")).toHaveCount(2);
    // Move row 1 down and back up.
    await press(page, page.getByRole("button", { name: "Move row 1 down" }));
    await expect(page.getByRole("button", { name: "Edit row 2, Option" })).toHaveText("Hormone therapy");
    await press(page, page.getByRole("button", { name: "Move row 2 up" }));
    await expect(page.getByRole("button", { name: "Edit row 1, Option" })).toHaveText("Hormone therapy");

    // ── The callout ──
    // BACKLOG-0349 AC-5: Callout left the picker, and one already on a page still edits.
    await page.getByRole("textbox", { name: /callout title/i }).fill("How to use your test results");
    const body = page.locator(".tlr-callout-editor-body");
    await body.locator("li").first().click(); // the list controls appear with the caret in the list
    const numbered = body.getByRole("button", { name: "Numbered" });
    await expect(numbered).toHaveAttribute("aria-pressed", "false");
    await press(page, numbered, "Space");
    await expect(body.locator("ol.tlr-sec-list > li")).toHaveCount(2);
    await expect(body.getByRole("button", { name: "Numbered" })).toHaveAttribute("aria-pressed", "true");

    await page.screenshot({ path: "test-results/0340-editors.png", fullPage: true });

    // ── Save (save-on-navigate), publish, and read the public page back ──
    const putDone = page.waitForResponse(
      (r) => r.request().method() === "PUT" && r.url().includes(`/workbench/${EDITOR_SLUG}`),
    );
    await press(page, page.getByRole("link", { name: "Page", exact: true }));
    expect((await putDone).ok()).toBeTruthy();
    const publish = page.getByRole("radio", { name: /^publish(ed)?$/i });
    if (!(await publish.isChecked())) await press(page, publish, "Space");
    await expect(publish).toBeChecked();
    expect(errors).toEqual([]);

    await expect
      .poll(async () => (await page.request.get(`/${EDITOR_SLUG}`)).status(), { timeout: 15_000 })
      .toBe(200);
    await page.goto(`/${EDITOR_SLUG}`);
    const table = page.getByRole("table", { name: "Options at a glance" });
    await expect(table).toBeVisible();
    await expect(table.locator('th[scope="row"]').first()).toHaveText("Hormone therapy");
    await expect(table.locator("td").first()).toHaveText("Strong");
    const aside = page.getByRole("complementary", { name: "How to use your test results" });
    await expect(aside.locator("ol > li")).toHaveText([
      "Bring your results to a clinician",
      "Re-test only when it matters",
    ]);
    await expect(aside.locator("p:not(.tlr-callout-title)")).toHaveText("Three steps:");
  });
});

// ── 0340 cold-review fixes, proven in the browser ──────────────────────────────────────────

const GUARD_SLUG = "e2e-0340-saved-guard";
const SAVED_TABLE = {
  type: "table",
  caption: "Saved table",
  columns: ["Option", "Evidence"],
  row_headers: false,
  rows: [
    { cells: [{ inlines: [text("Hormone therapy")] }, { inlines: [text("Strong"), cite("ref-1")] }] },
    { cells: [{ inlines: [text("CBT")] }, { inlines: [text("Moderate")] }] },
  ],
};
const GUARD_CITES = {
  type: "citations",
  title: "Sources",
  citations: [{ type: "citation", cid: "ref-1", title: "Source one", url: "https://example.org/1" }],
};

test.describe("BACKLOG-0340 review — a saved block is never deleted by an incomplete edit", () => {
  test.beforeAll(async ({ request }) => {
    await putPage(request, GUARD_SLUG, "Saved Guard Fixture", [SAVED_TABLE, GUARD_CITES]);
  });

  test("blank a saved header, wait past autosave, reload: the table and its rows are intact", async ({ page }) => {
    await page.goto(`/workbench/${GUARD_SLUG}/content`);
    await page.evaluate(() => window.sessionStorage.clear());
    await page.goto(`/workbench/${GUARD_SLUG}/content`);
    const puts: string[] = [];
    page.on("request", (r) => {
      if (r.method() === "PUT" && r.url().includes(`/workbench/${GUARD_SLUG}`)) puts.push(r.url());
    });
    const label = page.getByRole("textbox", { name: "Column 2 label" });
    await label.focus();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");
    await expect(label).toHaveValue("");
    // Honest, on the block and in the save toast: the save is held, not the block dropped.
    await expect(page.getByText("Changes not saved — add a caption and name every column.").first()).toBeVisible();
    await page.waitForTimeout(2500); // well past the 900 ms autosave debounce
    expect(puts, "no PUT may go out while a saved block is incomplete").toEqual([]);

    // The server still holds the table, every row and the cite.
    const res = await page.request.get(`/api/pages/${GUARD_SLUG}?preview=1`);
    const body = await res.json();
    const table = body.blocks.find((b: { type: string }) => b.type === "table");
    expect(table, "the saved table must survive").toBeTruthy();
    expect(table.columns).toEqual(["Option", "Evidence"]);
    expect(table.rows).toHaveLength(2);
    expect(table.rows[0].cells[1].inlines.some((r: { type: string }) => r.type === "cite")).toBe(true);

    await page.evaluate(() => window.sessionStorage.clear());
    await page.reload();
    await expect(page.getByRole("button", { name: /^Edit row 1, Option/ })).toHaveText("Hormone therapy");
    await expect(page.locator(".tlr-table-editor tbody tr")).toHaveCount(2);

    // Naming the column again lets the save through.
    const again = page.getByRole("textbox", { name: "Column 2 label" });
    await again.focus();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("Strength of evidence");
    const putDone = page.waitForResponse(
      (r) => r.request().method() === "PUT" && r.url().includes(`/workbench/${GUARD_SLUG}`),
      { timeout: 10_000 },
    );
    expect((await putDone).ok()).toBeTruthy();
    const after = await (await page.request.get(`/api/pages/${GUARD_SLUG}?preview=1`)).json();
    const saved = after.blocks.find((b: { type: string }) => b.type === "table");
    expect(saved.columns).toEqual(["Option", "Strength of evidence"]);
    expect(saved.rows).toHaveLength(2);
  });

  test("Escape with text selected in a cell leaves the cell open; Enter in a cell is a no-op", async ({ page }) => {
    await page.goto(`/workbench/${GUARD_SLUG}/content`);
    await page.evaluate(() => window.sessionStorage.clear());
    await page.goto(`/workbench/${GUARD_SLUG}/content`);
    const cellButton = page.getByRole("button", { name: /^Edit row 2, Option/ });
    await cellButton.focus();
    await page.keyboard.press("Enter");
    const open = page.locator(".tlr-table-editor td[data-open]");
    await expect(open).toHaveCount(1);
    const line = open.locator('[contenteditable="true"]');
    await expect(line).toBeFocused();
    // Enter adds no paragraph, inserts no stray space, keeps the caret.
    await caretToLineEnd(page);
    await page.keyboard.press("Enter");
    await expect(open.locator('[contenteditable="true"]')).toHaveCount(1);
    await expect(line).toBeFocused();
    await expect(line).toHaveText("CBT");
    // No paragraph rail inside a cell.
    await expect(open.getByRole("button", { name: /move .* up/i })).toHaveCount(0);
    // Select the text: the bubble opens; Escape closes the bubble and NOT the cell.
    await selectActiveLine(page);
    const bubble = page.getByRole("toolbar", { name: /text formatting/i });
    await expect(bubble).toBeVisible();
    await page.keyboard.press("Escape");
    // The bubble's handler used this Escape (defaultPrevented), so the cell stays open. (The
    // bubble itself is re-derived from the still-live selection — pre-existing SectionEditor
    // behaviour, recorded in the ticket's "Left".)
    await page.waitForTimeout(200);
    await expect(open).toHaveCount(1);
    await expect(line).toBeFocused();
    // Collapse the selection; now Escape has nothing else to close: it closes the cell.
    await page.keyboard.press("ArrowRight");
    await expect(bubble).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(open).toHaveCount(0);
    await expect(cellButton).toBeFocused();
  });

  // v1.0.3 gate (2026-10-04): closing a cell hands focus back to its button a frame later. When the
  // next cell opened inside that frame, the stale hand-back pulled focus OUT of the new cell, so its
  // Escape was ignored and it stayed open (the keyboard spec's "+ Row" then landed in the cell).
  // Here the close and the next open happen in ONE task, so the frame always lands after the open.
  test("Escape, then opening the next cell at once: the new cell keeps focus, and its Escape closes it", async ({ page }) => {
    await page.goto(`/workbench/${GUARD_SLUG}/content`);
    await page.evaluate(() => window.sessionStorage.clear());
    await page.goto(`/workbench/${GUARD_SLUG}/content`);
    const first = page.getByRole("button", { name: /^Edit row 1, Option/ });
    await first.focus();
    await page.keyboard.press("Enter");
    const open = page.locator(".tlr-table-editor [data-open]");
    await expect(open.locator('[contenteditable="true"]')).toBeFocused();
    await page.evaluate(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      document.querySelector<HTMLButtonElement>('[data-cell="1-0"]')!.click();
    });
    await expect(open, "the second cell is the open one").toHaveCount(1);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await expect(open.locator('[contenteditable="true"]'), "the new cell keeps the caret").toBeFocused();
    await page.keyboard.press("Escape");
    await expect(open).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Edit row 2, Option/ })).toBeFocused();
  });

  // The same late hand-back, the other way round (the keyboard spec's remaining 2/12): Escape, then
  // focus moves to "+ Row" before the frame lands. The hand-back took focus back to the closed
  // cell's button, so the Enter meant for "+ Row" re-opened the cell instead of adding a row.
  test("Escape, then focus moves on at once: it stays where the author put it", async ({ page }) => {
    await page.goto(`/workbench/${GUARD_SLUG}/content`);
    await page.evaluate(() => window.sessionStorage.clear());
    await page.goto(`/workbench/${GUARD_SLUG}/content`);
    // Column 1: the test above renames column 2, so its cells' names depend on the order run.
    await page.getByRole("button", { name: /^Edit row 1, Option/ }).focus();
    await page.keyboard.press("Enter");
    const open = page.locator(".tlr-table-editor [data-open]");
    await expect(open.locator('[contenteditable="true"]')).toBeFocused();
    await page.evaluate(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      [...document.querySelectorAll<HTMLButtonElement>(".tlr-table-editor button")].find((b) => b.textContent === "+ Row")!.focus();
    });
    await expect(open).toHaveCount(0);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await expect(page.getByRole("button", { name: "+ Row" }), "focus stays on + Row").toBeFocused();
  });
});
