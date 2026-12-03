import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { expectNoSeriousA11yViolations } from "./axe";
import { trackConsoleErrors } from "./console";

// BACKLOG-0417 — PP-14 instance e2e for the code-sample block and its vendored monospace face.
//
//   1. THE PUBLISHED PAGE, written through the API: the sample is text (an author's `<script>`
//      is characters, and nothing runs), whitespace verbatim, set in IBM Plex Mono; axe (public
//      rules, which include scrollable-region-focusable); 320px with no sideways page scroll
//      while the sample scrolls inside its own box; print wraps instead of clipping.
//   2. AC-5: the mono woff2 is fetched on the page that renders a sample and on no other.
//   3. THE WORKBENCH: + Panel → Code sample, held back until it has code, typed from the
//      keyboard, saved, published and read back.

const RENDER_SLUG = "e2e-0417-code-sample";
const PLAIN_SLUG = "e2e-0417-no-sample";
const EDITOR_SLUG = "e2e-0417-editor";

// A line far wider than any phone, an author's markup that must stay text, and whitespace that
// must survive: a tab, a blank line, a trailing space.
const LONG = `const veryLongIdentifierName = ["${"abcdefghij".repeat(14)}"];`;
const CODE = `<script>window.__pwned = true</script>\n\tif (a && b) {\n\n  ${LONG} \n}\n`;

const text = (t: string) => ({ type: "text", text: t });
const section = (h: string, p: string) => ({
  type: "section",
  headline: { type: "h2", inlines: [{ text: h }] },
  content: [{ type: "p", inlines: [text(p)] }],
});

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

/** Every font file the page asked for, by name. */
function trackFonts(page: Page): string[] {
  const fonts: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/fonts/")) fonts.push(r.url().split("/").pop() ?? "");
  });
  return fonts;
}

test.describe("BACKLOG-0417 — the published page", () => {
  test.beforeAll(async ({ request }) => {
    await putPage(request, RENDER_SLUG, "Code Sample Fixture", [
      section("Before", "A paragraph before the sample."),
      { type: "code_sample", code: CODE, language: "TypeScript", caption: "The guard, as shipped" },
    ]);
    await putPage(request, PLAIN_SLUG, "No Sample Fixture", [section("Plain", "Prose, and no code.")]);
  });

  test("semantics: a named, focusable region; the code is text, verbatim; nothing it says runs", async ({ page }) => {
    const errors = trackConsoleErrors(page);
    await page.goto(`/${RENDER_SLUG}`);
    const region = page.getByRole("region", { name: "The guard, as shipped" });
    await expect(region).toBeVisible();
    await expect(region).toHaveAttribute("tabindex", "0");
    expect(await region.locator("code").evaluate((c) => c.textContent)).toBe(CODE);
    expect(await page.evaluate(() => (window as unknown as { __pwned?: boolean }).__pwned)).toBeUndefined();
    await expect(page.locator("figure.tlr-code-sample figcaption")).toHaveText("The guard, as shipped");
    await expect(page.locator(".tlr-code-sample-lang")).toHaveText(/typescript/i);
    // The vendored face, with the platform mono behind it.
    const family = await region.evaluate((el) => getComputedStyle(el).fontFamily);
    expect(family).toMatch(/^"?IBM Plex Mono"?, ui-monospace/);
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.fonts.check('400 14px "IBM Plex Mono"'))).toBe(true);
    expect(errors).toEqual([]);
  });

  test("axe: no serious WCAG 2.1 AA violation (public-page rules)", async ({ page }) => {
    await page.goto(`/${RENDER_SLUG}`);
    await expectNoSeriousA11yViolations(page, undefined, { publicPage: true });
  });

  for (const width of [375, 320]) {
    test(`phone (${width}px): the sample scrolls inside its box; the page never scrolls sideways`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`/${RENDER_SLUG}`);
      const scroll = await page.evaluate(() => ({
        sw: document.documentElement.scrollWidth,
        iw: window.innerWidth,
      }));
      expect(scroll.sw, "the page must not scroll sideways").toBeLessThanOrEqual(scroll.iw);
      const pre = page.locator(".tlr-code-sample-pre");
      const box = await pre.evaluate((el) => ({
        scroll: el.scrollWidth,
        client: el.clientWidth,
        right: el.getBoundingClientRect().right,
      }));
      expect(box.scroll, "the long line scrolls inside the sample").toBeGreaterThan(box.client);
      expect(box.right).toBeLessThanOrEqual(width);
      // A keyboard reaches it and scrolls it.
      await pre.focus();
      await page.keyboard.press("End");
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("ArrowRight");
      await expect.poll(() => pre.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
      await expectNoSeriousA11yViolations(page, ".tlr-code-sample", { publicPage: true });
      await page.screenshot({ path: `test-results/0417-phone-${width}.png`, fullPage: true });
    });
  }

  test("print: long lines wrap instead of clipping", async ({ page }) => {
    await page.setViewportSize({ width: 600, height: 900 });
    await page.goto(`/${RENDER_SLUG}`);
    await page.emulateMedia({ media: "print" });
    const pre = page.locator(".tlr-code-sample-pre");
    await expect(pre).toHaveCSS("white-space", "pre-wrap");
    const box = await pre.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
    expect(box.scroll).toBeLessThanOrEqual(box.client + 1);
  });

  test("AC-5: the mono face is fetched where a sample renders, and nowhere else", async ({ page }) => {
    const fonts = trackFonts(page);
    await page.goto(`/${PLAIN_SLUG}`);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForLoadState("networkidle");
    expect(fonts.filter((f) => f.startsWith("ibm-plex-mono"))).toEqual([]);

    await page.goto(`/${RENDER_SLUG}`);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForLoadState("networkidle");
    expect(fonts).toContain("ibm-plex-mono-400-latin.woff2");
    // Never preloaded: the request came from the paint, not from a <link rel=preload>.
    await expect(page.locator('link[rel="preload"][href*="ibm-plex-mono"]')).toHaveCount(0);
  });
});

test.describe("BACKLOG-0417 — the Workbench editor", () => {
  test.beforeAll(async ({ request }) => {
    await putPage(request, EDITOR_SLUG, "Code Sample Editor Fixture", []);
  });

  test("add a code sample, type it, save, publish, read it back", async ({ page }) => {
    const errors = trackConsoleErrors(page);
    await page.goto(`/workbench/${EDITOR_SLUG}/content`);
    await page.evaluate(() => window.sessionStorage.clear());
    await page.goto(`/workbench/${EDITOR_SLUG}/content`);

    await page.getByRole("button", { name: /\+\s*panel/i }).last().focus();
    await page.keyboard.press("Enter");
    await page.getByRole("tab", { name: "Code" }).click(); // BACKLOG-0349
    await page.getByRole("button", { name: /^code sample\b/i }).focus();
    await page.keyboard.press("Enter");

    const editor = page.locator(".tlr-code-sample-editor");
    await expect(editor).toBeVisible();
    await expect(page.getByText("Not saved yet — add the code.")).toBeVisible();

    await editor.getByRole("textbox", { name: "Code", exact: true }).focus();
    await page.keyboard.type("for (const x of xs) {\n  console.log(x);\n}");
    await expect(page.getByText("Not saved yet — add the code.")).toHaveCount(0);
    await page.keyboard.press("Tab"); // Tab leaves the code field (PQ-10), it does not indent
    await expect(editor.getByRole("textbox", { name: "Language" })).toBeFocused();
    await page.keyboard.type("JavaScript");
    await page.keyboard.press("Tab");
    await page.keyboard.type("Log every item");

    // The preview is the published composition (PQ-23).
    const preview = editor.getByRole("region", { name: "Log every item (preview)" });
    await expect(preview.locator("code")).toHaveText("for (const x of xs) {\n  console.log(x);\n}");
    await page.screenshot({ path: "test-results/0417-editor.png", fullPage: true });

    const putDone = page.waitForResponse(
      (r) => r.request().method() === "PUT" && r.url().includes(`/workbench/${EDITOR_SLUG}`),
    );
    await page.getByRole("link", { name: "Page", exact: true }).focus();
    await page.keyboard.press("Enter");
    expect((await putDone).ok()).toBeTruthy();
    const publish = page.getByRole("radio", { name: /^publish(ed)?$/i });
    if (!(await publish.isChecked())) {
      await publish.focus();
      await page.keyboard.press("Space");
    }
    await expect(publish).toBeChecked();
    expect(errors).toEqual([]);

    await expect
      .poll(async () => (await page.request.get(`/${EDITOR_SLUG}`)).status(), { timeout: 15_000 })
      .toBe(200);
    await page.goto(`/${EDITOR_SLUG}`);
    const region = page.getByRole("region", { name: "Log every item" });
    await expect(region.locator("code")).toHaveText("for (const x of xs) {\n  console.log(x);\n}");
    await expect(page.locator(".tlr-code-sample-lang")).toHaveText(/javascript/i);
  });
});
