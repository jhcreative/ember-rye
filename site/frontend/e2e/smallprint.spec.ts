import { expect, test, type APIRequestContext } from "@playwright/test";
import { expectNoSeriousA11yViolations } from "./axe";
import { trackConsoleErrors } from "./console";

// BACKLOG-0414 — PP-14 instance e2e for the small-print block.
//
//   1. THE PUBLISHED PAGE, written through the API: right after a blockquote (ST-10's small print
//      outside the quote marks) and at the end of the post; a smaller step than the body, muted,
//      AA (axe's colour-contrast on the real ground, public rules); readable at 375 and 320 with
//      no sideways page scroll; plain text in the DOM.
//   2. THE WORKBENCH: + Panel → Small print, held back until it says something, typed from the
//      keyboard, saved, published and read back.

const RENDER_SLUG = "e2e-0414-smallprint";
const EDITOR_SLUG = "e2e-0414-editor";
const DISCLAIMER =
  "This show is for information only and is not intended to diagnose, treat, or cure any disease.";
const LONG_URL = `https://example.org/${"a-very-long-path-segment-".repeat(6)}`;

const text = (t: string, over: Record<string, unknown> = {}) => ({ type: "text", text: t, ...over });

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

test.describe("BACKLOG-0414 — the published page", () => {
  test.beforeAll(async ({ request }) => {
    await putPage(request, RENDER_SLUG, "Small Print Fixture", [
      {
        type: "section",
        headline: { type: "h2", inlines: [{ text: "Episode notes" }] },
        content: [{ type: "p", inlines: [text("The body copy, at the body size.")] }],
      },
      { type: "blockquote", quote: "I slept through the night for the first time in a year." },
      {
        type: "smallprint",
        inlines: [text("One listener's experience, not a claim about any product.")],
        marker: "claim-note",
      },
      {
        type: "smallprint",
        inlines: [text(`${DISCLAIMER} `), text("Read the terms", { href: "/terms" }), text(` ${LONG_URL}`)],
        marker: "podcast-disclaimer",
      },
    ]);
  });

  test("after the quote and at the end: plain text, a smaller step, muted, links underlined", async ({ page }) => {
    const errors = trackConsoleErrors(page);
    await page.goto(`/${RENDER_SLUG}`);
    const notes = page.locator("p.tlr-smallprint");
    await expect(notes).toHaveCount(2);
    // ST-10's place: the quote's figure, then the small print, outside the quote marks.
    expect(
      await page.locator("figure.tlr-quote + p.tlr-smallprint").evaluate((p) => p.textContent),
    ).toBe("One listener's experience, not a claim about any product.");
    await expect(notes.last()).toContainText(DISCLAIMER);
    await expect(page.getByText("podcast-disclaimer")).toHaveCount(0);

    const body = await page.locator(".tlr-section p").first().evaluate((p) => parseFloat(getComputedStyle(p).fontSize));
    const small = await notes.last().evaluate((p) => parseFloat(getComputedStyle(p).fontSize));
    expect(small).toBeLessThan(body);
    expect(small).toBeGreaterThanOrEqual(12); // fine print, still read without zoom
    await expect(notes.last()).toHaveCSS("color", "rgb(85, 85, 85)");
    await expect(notes.last().getByRole("link", { name: "Read the terms" })).toHaveCSS(
      "text-decoration-line",
      "underline",
    );

    // Closed up under the quote: much nearer it than a paragraph gap.
    const gap = await page.evaluate(() => {
      const q = document.querySelector("figure.tlr-quote")!.getBoundingClientRect();
      const s = document.querySelector("figure.tlr-quote + p.tlr-smallprint")!.getBoundingClientRect();
      return s.top - q.bottom;
    });
    expect(gap).toBeLessThan(20);
    // 0453: the quote has no block margin of its own, and the small print holds 0.75rem.
    const margins = await page.evaluate(() => {
      const q = getComputedStyle(document.querySelector("figure.tlr-quote")!);
      const s = getComputedStyle(document.querySelector("figure.tlr-quote + p.tlr-smallprint")!);
      return [q.marginBlockStart, q.marginBlockEnd, s.marginBlockStart];
    });
    expect(margins).toEqual(["0px", "0px", "12px"]);
    expect(errors).toEqual([]);
  });

  test("axe: no serious WCAG 2.1 AA violation, contrast included (public-page rules)", async ({ page }) => {
    await page.goto(`/${RENDER_SLUG}`);
    await expectNoSeriousA11yViolations(page, undefined, { publicPage: true });
  });

  for (const width of [375, 320]) {
    test(`phone (${width}px): readable, not collapsed, no sideways page scroll`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`/${RENDER_SLUG}`);
      const scroll = await page.evaluate(() => ({
        sw: document.documentElement.scrollWidth,
        iw: window.innerWidth,
      }));
      expect(scroll.sw, "the page must not scroll sideways").toBeLessThanOrEqual(scroll.iw);
      const last = page.locator("p.tlr-smallprint").last();
      await expect(last).toBeVisible();
      const box = await last.boundingBox();
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
      await expectNoSeriousA11yViolations(page, "p.tlr-smallprint", { publicPage: true });
      await page.screenshot({ path: `test-results/0414-phone-${width}.png`, fullPage: true });
    });
  }
});

test.describe("BACKLOG-0414 — the Workbench editor", () => {
  test.beforeAll(async ({ request }) => {
    await putPage(request, EDITOR_SLUG, "Small Print Editor Fixture", [
      { type: "blockquote", quote: "A quote that needs a note." },
    ]);
  });

  test("add small print under a quote, type it, save, publish, read it back", async ({ page }) => {
    const errors = trackConsoleErrors(page);
    await page.goto(`/workbench/${EDITOR_SLUG}/content`);
    await page.evaluate(() => window.sessionStorage.clear());
    await page.goto(`/workbench/${EDITOR_SLUG}/content`);

    await page.getByRole("button", { name: /\+\s*panel/i }).last().focus();
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: /^small print\b/i }).focus();
    await page.keyboard.press("Enter");

    const editor = page.locator(".tlr-smallprint-editor");
    await expect(editor).toBeVisible();
    await expect(page.getByText("Not saved yet — add the fine print.")).toBeVisible();
    await editor.locator('[contenteditable="true"]').first().focus();
    await page.keyboard.type("Not medical advice.");
    await expect(page.getByText("Not saved yet — add the fine print.")).toHaveCount(0);
    // No foot offers: one paragraph, nothing to add beside it.
    await expect(editor.getByRole("button", { name: /^\+ (paragraph|list|subheading)/i })).toHaveCount(0);
    await page.screenshot({ path: "test-results/0414-editor.png", fullPage: true });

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
    await expect(page.locator("figure.tlr-quote + p.tlr-smallprint")).toHaveText("Not medical advice.");
  });
});
