import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { expectNoSeriousA11yViolations } from "./axe";
import { trackConsoleErrors } from "./console";

// BACKLOG-0437 — PP-14 instance e2e for the Workbench code editor that starts short and grows.
//
//   AC-1  an empty Code block's editor is 168px (40% of 420) and shows five lines.
//   AC-2  it grows with its code to 420px, then the code scrolls inside; it shrinks back.
//   AC-3  the wheel over an editor with nothing to scroll scrolls the PAGE.
//   AC-4  + Panel → Code opens the starter for the next free feature-N, caret inside the HTML.
//   AC-5  a block left as its starter is held back with the note, and never reaches the server.
//   AC-6  typing at 30 ms a character never moves the caret (0412).
//   AC-8  at 1440×900 and 390×844, with axe 0 on the editor.

const SLUG = "e2e-0437-code-editor";
const EXISTING = {
  type: "code",
  html: '<div class="feature-2"></div>',
  scss: ".feature-2 { color: inherit; }",
  js: "",
};
const filler = (n: number) => ({
  type: "section",
  headline: { type: "h2", inlines: [{ text: `Filler ${n}` }] },
  content: [{ type: "p", inlines: [{ type: "text", text: "A paragraph, so the page has somewhere to scroll. ".repeat(12) }] }],
});

async function putPage(request: APIRequestContext) {
  const existing = await request.get(`/api/pages/${SLUG}?preview=1`);
  if (existing.status() === 404) {
    const created = await request.post("/api/pages", {
      data: { slug: SLUG, title: "E2E Code Editor Grow", html: "", js: "", scss: "", nav_area: "private" },
    });
    expect(created.ok(), await created.text()).toBeTruthy();
  }
  const put = await request.put(`/api/pages/${SLUG}`, {
    data: {
      title: "E2E Code Editor Grow",
      html: "",
      js: "",
      scss: "",
      content_mode: "blocks",
      blocks: [EXISTING, filler(1), filler(2), filler(3), filler(4)],
      status: "draft",
    },
  });
  expect(put.ok(), await put.text()).toBeTruthy();
}

/** The text Monaco renders in one editor, its non-breaking spaces read as spaces. */
const editorText = (editor: Locator) =>
  editor.locator(".view-lines").evaluate((el) => (el as HTMLElement).innerText.replace(/ /g, " "));

const boxHeight = (box: Locator) => box.evaluate((el) => Math.round(el.getBoundingClientRect().height));

/** The nearest ancestor that scrolls vertically: the Workbench's block pane, not the window. */
const scrollerTop = (box: Locator) =>
  box.evaluate((el) => {
    let n: HTMLElement | null = el.parentElement;
    while (n && !(n.scrollHeight > n.clientHeight && /auto|scroll/.test(getComputedStyle(n).overflowY))) {
      n = n.parentElement;
    }
    return (n ?? document.scrollingElement ?? document.documentElement).scrollTop;
  });

/**
 * Wait until a Code block's editor has SETTLED (found on Tier 3): CodeColumns first renders the
 * three-column layout at an assumed width, then measures, restores the author's column widths and,
 * when narrow, rebuilds as one tab. A click or keystroke sent mid-way lands in an editor that is
 * about to move or be replaced. Settled = the layout for this width, its editors, and the first
 * editor's box unchanged across two reads.
 */
async function settled(block: Locator, narrow: boolean) {
  await expect(block.locator(".tlr-code-columns--subtab")).toHaveCount(narrow ? 1 : 0);
  await expect(block.locator(".monaco-editor")).toHaveCount(narrow ? 1 : 3);
  let last = "";
  await expect
    .poll(
      async () => {
        const now = JSON.stringify(await block.locator(".monaco-editor").first().boundingBox());
        const same = now === last;
        last = now;
        return same;
      },
      { intervals: [200] },
    )
    .toBe(true);
}

/**
 * The editor's own modifier key (found on Tier 3). Monaco picks its keybindings from the browser's
 * user agent, and the chromium project runs as Desktop Chrome on WINDOWS, so Monaco binds Ctrl
 * even on a Mac host, where Playwright's `ControlOrMeta` sends Meta and select-all did nothing.
 */
const editorMod = async (page: Page) =>
  (await page.evaluate(() => /Mac/.test(navigator.userAgent))) ? "Meta" : "Control";

async function addCodeBlock(page: Page) {
  await page.getByRole("button", { name: /\+\s*panel/i }).first().focus();
  await page.keyboard.press("Enter");
  await page.getByRole("tab", { name: "Code" }).click(); // BACKLOG-0349
  await page.getByRole("button", { name: /^code raw html/i }).focus();
  await page.keyboard.press("Enter");
}

for (const vp of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test.describe(`BACKLOG-0437 — the code editor at ${vp.width}×${vp.height}`, () => {
    test.use({ viewport: vp });
    const narrow = vp.width < 720; // CodeColumns' SUBTAB_BELOW, which the block's width crosses here

    test.beforeEach(async ({ request, page }) => {
      await putPage(request);
      await page.goto(`/workbench/${SLUG}/content`);
      await page.evaluate(() => window.sessionStorage.clear());
      await page.goto(`/workbench/${SLUG}/content`);
      await settled(page.locator(".tlr-code-block-editor").first(), narrow);
    });

    test("AC-1/3: an empty editor is 168px with five lines, and the wheel over it scrolls the page", async ({ page }) => {
      const block = page.locator(".tlr-code-block-editor").first();
      await expect(block.locator(".monaco-editor").first()).toBeVisible();
      await expect.poll(() => boxHeight(block)).toBe(168);
      // Five 22px lines fit in the editor body, under its header.
      const body = block.locator(".tlr-code-col-body, .tlr-code-subtab-body").first();
      expect(await body.evaluate((el) => el.clientHeight)).toBeGreaterThanOrEqual(5 * 22);

      await block.scrollIntoViewIfNeeded();
      const before = await scrollerTop(block);
      const r = await block.boundingBox();
      if (!r) throw new Error("no editor box");
      await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
      await page.mouse.wheel(0, 300);
      await expect.poll(() => scrollerTop(block)).toBeGreaterThan(before);
      await expectNoSeriousA11yViolations(page, ".tlr-code-block-editor");
    });

    test("AC-4/5: + Panel → Code opens feature-3 with the caret inside its container, held back untouched", async ({ page }) => {
      const errors = trackConsoleErrors(page);
      await addCodeBlock(page);
      const block = page.locator(".tlr-code-block-editor").first(); // inserted at the top
      const html = block.locator(".monaco-editor").first();
      await expect(html).toBeVisible();
      await expect.poll(() => editorText(html)).toContain('<div class="feature-3">');
      await expect(page.getByText("Not saved yet — add your code to the starter.")).toBeVisible();
      await expect.poll(() => boxHeight(block)).toBe(168);

      // The caret is in the HTML editor, on the blank line inside the container. (Monaco 0.57 takes
      // input through a native EditContext element, not a textarea, so ask where focus is.)
      await expect.poll(() => html.evaluate((el) => el.contains(document.activeElement))).toBe(true);
      await page.keyboard.type("Hi");
      await expect.poll(() => editorText(html)).toMatch(/<div class="feature-3">\n\s+Hi\n<\/div>/);
      await expect(page.getByText("Not saved yet — add your code to the starter.")).toHaveCount(0);

      // Undo back to the starter: held back again.
      await page.keyboard.press("Backspace");
      await page.keyboard.press("Backspace");
      await expect(page.getByText("Not saved yet — add your code to the starter.")).toBeVisible();
      await expectNoSeriousA11yViolations(page, ".tlr-code-block-editor");
      await page.screenshot({ path: `test-results/0437-starter-${vp.width}.png`, fullPage: true });

      // Leave: the save goes out without the untouched starter.
      const putDone = page.waitForResponse(
        (res) => res.request().method() === "PUT" && res.url().includes(`/workbench/${SLUG}`),
      );
      await page.getByRole("link", { name: "Page", exact: true }).focus();
      await page.keyboard.press("Enter");
      await putDone.catch(() => null); // a clean page may not save at all; the read-back decides
      const stored = await (await page.request.get(`/api/pages/${SLUG}?preview=1`)).json();
      const codes = (stored.blocks as { type: string; html?: string }[]).filter((b) => b.type === "code");
      expect(codes.map((b) => b.html)).toEqual([EXISTING.html]);
      expect(errors).toEqual([]);
    });

    test("review M-1: a rebuild (tab switch, resize across the breakpoint) never re-places the caret or takes focus", async ({ page }) => {
      await addCodeBlock(page);
      const block = page.locator(".tlr-code-block-editor").first();
      const first = block.locator(".monaco-editor").first();
      await expect.poll(() => first.evaluate((el) => el.contains(document.activeElement))).toBe(true);
      const focusInEditor = () =>
        block.evaluate((el) => !!document.activeElement?.closest(".monaco-editor") && el.contains(document.activeElement));
      await settled(block, narrow);
      if (narrow) {
        for (const tab of ["SCSS", "JS", "HTML"]) {
          await block.getByRole("radio", { name: tab }).click();
          await expect(block.locator(".monaco-editor").first()).toBeVisible();
          await page.waitForTimeout(300); // let the rebuilt editor finish creating
          expect(await focusInEditor(), `${tab}: focus stays on the tab`).toBe(false);
          await expect(block.getByRole("radio", { name: tab })).toBeFocused();
        }
      } else {
        await page.setViewportSize({ width: 390, height: 844 }); // the columns rebuild as tabs
        await expect(block.locator(".tlr-code-columns--subtab")).toBeVisible();
        await page.waitForTimeout(300);
        expect(await focusInEditor()).toBe(false);
      }
    });

    // Cesar's final review M-A: the narrow layout remembers the author's last tab (one pref for every
    // Code block). A new block must still open on HTML with the caret placed, not on that tab with
    // the caret pending until a later tap on HTML opens the keyboard. Narrow only: wide shows all three.
    if (narrow) {
      test("review M-A: a remembered JS tab does not keep a new block's caret out of its HTML", async ({ page }) => {
        await page.evaluate(() => {
          const key = "tlr.code.columns.v1";
          const prefs = JSON.parse(window.localStorage.getItem(key) ?? "{}");
          window.localStorage.setItem(key, JSON.stringify({ ...prefs, activeSubTab: "js" }));
        });
        await page.reload();
        const existing = page.locator(".tlr-code-block-editor").first();
        await settled(existing, narrow);
        await expect(existing.getByRole("radio", { name: "JS" })).toBeChecked(); // the pref took

        await addCodeBlock(page);
        const block = page.locator(".tlr-code-block-editor").first();
        await expect(block.getByRole("radio", { name: "HTML" })).toBeChecked();
        const html = block.locator(".monaco-editor").first();
        await expect.poll(() => html.evaluate((el) => el.contains(document.activeElement))).toBe(true);
        await page.keyboard.type("Hi");
        await expect.poll(() => editorText(html)).toMatch(/<div class="feature-3">\n\s+Hi\n<\/div>/);
      });
    }

    test("AC-2: grows with its code to 420px, scrolls inside past it, and shrinks back", async ({ page }) => {
      const block = page.locator(".tlr-code-block-editor").first();
      const html = block.locator(".monaco-editor").first();
      const mod = await editorMod(page);
      await html.click();
      await page.keyboard.press(`${mod}+End`);
      for (let i = 0; i < 4; i++) await page.keyboard.press("Enter");
      await expect.poll(() => boxHeight(block)).toBe(168); // five lines still fit the empty box
      for (let i = 0; i < 4; i++) await page.keyboard.press("Enter");
      const grown = await boxHeight(block);
      expect(grown).toBeGreaterThan(168); // nine lines do not: it grew, and not yet to the cap
      expect(grown).toBeLessThan(420);
      for (let i = 0; i < 30; i++) await page.keyboard.press("Enter");
      await expect.poll(() => boxHeight(block)).toBe(420);
      // Past the cap the editor scrolls itself: its scrollbar's slider is shorter than its track
      // (Monaco virtualises its lines, so the DOM's own scrollHeight says nothing here). Polled:
      // Monaco redraws its scrollbar a frame after the box reaches the cap (Tier 3 read it early).
      const overflowing = () =>
        html.evaluate((el) => {
          const track = el.querySelector(".scrollbar.vertical")?.getBoundingClientRect().height ?? 0;
          const thumb = el.querySelector(".scrollbar.vertical .slider")?.getBoundingClientRect().height ?? 0;
          return thumb > 0 && thumb < track;
        });
      await expect.poll(overflowing).toBe(true);

      await page.keyboard.press(`${mod}+A`);
      await page.keyboard.press("Backspace");
      await expect.poll(() => boxHeight(block)).toBe(168);
    });

    test("AC-6 (0412): typing at 30 ms a character never moves the caret", async ({ page }) => {
      const block = page.locator(".tlr-code-block-editor").first();
      // The narrow layout shows one language behind a strip; the wide one shows all three.
      if (narrow) {
        await block.getByRole("radio", { name: "JS" }).click();
        await expect(block.getByRole("radio", { name: "JS" })).toBeChecked();
        await settled(block, narrow);
      }
      const target = narrow ? block.locator(".monaco-editor").first() : block.locator(".monaco-editor").last();
      await target.click();
      await page.keyboard.press(`${await editorMod(page)}+A`);
      await page.keyboard.press("Backspace");
      const typed = "const sum = [1, 2, 3].reduce((a, b) => a + b, 0); console.log(sum);";
      await page.keyboard.type(typed, { delay: 30 });
      // Monaco wraps the long line in its view; each visual line reads as its own line, so drop
      // the line breaks the wrap made (the typed text has none) and compare the rest exactly.
      await expect.poll(async () => (await editorText(target)).replace(/\n/g, "")).toBe(typed);
    });
  });
}
