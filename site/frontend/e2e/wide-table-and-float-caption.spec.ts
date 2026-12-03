/**
 * BACKLOG-0371 + 0372 — two RSB menopause-hub needs (handed to v1.0.4, due before 2026-11-03).
 *
 *   0371  a content table of four or more columns respects the PAGE's width (John, 2026-10-05:
 *         "if overall page is narrow - table stays narrow. when page has wide max, table is
 *         wide"). On a page already opened wide (a floated-image Section, as on the hub) it fills
 *         the wide column; on a text-only page it stays at 720 and widens nothing else; a table of
 *         three columns keeps 720 everywhere. On v1.0.3 the hub's six columns sat at 720 on a wide
 *         page: a 97px cell, 44 cells wrapping word by word.
 *   0372  a floated Section image keeps its caption: under the picture, at the picture's width, in
 *         the image block's caption voice; edited in place (typed key by key) and saved.
 *
 * Each half seeds its own pages, so 0371 runs (and fails) on v1.0.3 without 0372's caption key.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const NARROW = "e2e-table-narrow-page";
const WIDE = "e2e-table-wide-page";
const FLOAT = "e2e-float-caption";
const CAPTION = "Federico Zandomeneghi, Conversation at the Table, 1890.";
const JPG = readFileSync(
  fileURLToPath(new URL("./fixtures/video-cover-1920x1080.jpg", import.meta.url)),
);

const text = (t: string) => ({ type: "text", text: t });
const prose = (t = "The prose keeps its reading measure.") => ({
  type: "section",
  keep_narrow: false,
  content: [{ type: "p", inlines: [text(t)] }],
});
const table = (n: number) => ({
  type: "table",
  caption: `A ${n}-column comparison`,
  columns: Array.from({ length: n }, (_, i) => `Column ${i + 1}`),
  row_headers: true,
  rows: Array.from({ length: 4 }, (_, r) => ({
    cells: Array.from({ length: n }, (_, c) => ({
      inlines: [text(c === 0 ? `Option ${r + 1}` : "Moderate evidence from two randomised trials")],
    })),
  })),
});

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

async function upload(request: APIRequestContext): Promise<string> {
  const up = await request.post("/api/media", {
    multipart: { file: { name: "plate.jpg", mimeType: "image/jpeg", buffer: JPG }, name: `plate-${Date.now()}.jpg` },
  });
  expect(up.status(), await up.text()).toBe(201);
  return (await up.json()).id as string;
}

const width = async (page: Page, selector: string) =>
  (await page.locator(selector).first().boundingBox())!.width;

test.describe("BACKLOG-0371 — a wide table respects the page's width", () => {
  test.beforeAll(async ({ request }) => {
    const plate = await upload(request);
    const floated = {
      ...prose("A floated plate opens this page to the wide column, as on the hub."),
      image: { type: "figure", media_id: plate, alt: "A plate", placement: "float-right", float_width: 400 },
    };
    const image = { type: "image", media_id: plate, alt: "A plate", caption: "An image caption." };
    await putPage(request, NARROW, [prose(), image, table(6)]);
    await putPage(request, WIDE, [floated, table(6), table(3)]);
  });

  test("a text-only page stays narrow: the six-column table and the image keep 720", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/${NARROW}`);
    expect(await width(page, ".tlr-ctable-wrap")).toBeLessThanOrEqual(720);
    expect(await width(page, ".tlr-image-figure")).toBeLessThanOrEqual(720); // nothing widens
  });

  test("a wide page: six columns fill it, no data cell under 110px or past two lines", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/${WIDE}`);
    expect(await width(page, ".tlr-ctable-wrap--wide")).toBeGreaterThan(900);
    // The DATA cells: the hub's failure was prose wrapping one word per line (97px on v1.0.3).
    // A short row header ("Option 1") is sized to its longest word by table layout, by design.
    const cells = await page.locator(".tlr-ctable-wrap--wide tbody td").evaluateAll((els) =>
      els.map((el) => {
        const s = getComputedStyle(el);
        const inner = el.getBoundingClientRect().height - parseFloat(s.paddingTop) - parseFloat(s.paddingBottom);
        return { width: el.getBoundingClientRect().width, lines: Math.round(inner / parseFloat(s.lineHeight)) };
      }),
    );
    expect(cells.length).toBeGreaterThan(0);
    const narrowest = Math.min(...cells.map((c) => c.width));
    expect(narrowest, `narrowest data cell ${narrowest}px`).toBeGreaterThanOrEqual(110);
    expect(Math.max(...cells.map((c) => c.lines))).toBeLessThanOrEqual(2);
  });

  test("on the same wide page, three columns keep 720", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/${WIDE}`);
    const three = page.locator(".tlr-ctable-wrap:not(.tlr-ctable-wrap--wide)");
    expect((await three.boundingBox())!.width).toBeLessThanOrEqual(720);
  });

  test("at 375 the six-column table still stacks, with no sideways scroll", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(`/${WIDE}`);
    const display = await page
      .locator(".tlr-ctable-wrap--wide tbody tr")
      .first()
      .evaluate((el) => getComputedStyle(el).display);
    expect(display).not.toBe("table-row");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  });
});

test.describe("BACKLOG-0372 — a float keeps its caption", () => {
  test.beforeAll(async ({ request }) => {
    const plate = await upload(request);
    await putPage(request, FLOAT, [
      {
        ...prose("Prose wraps around the plate. ".repeat(30)),
        image: { type: "figure", media_id: plate, alt: "A plate", placement: "float-right", float_width: 400, caption: CAPTION },
      },
      // An image block's caption on the same page, the voice the float's must match.
      { type: "image", media_id: plate, alt: "Another plate", caption: "An image caption." },
    ]);
  });

  for (const [name, vw] of [["desktop", 1280], ["phone", 375]] as const) {
    test(`${name}: under the picture, at the picture's width, in the image caption's voice`, async ({ page }, info) => {
      await page.setViewportSize({ width: vw, height: 900 });
      await page.goto(`/${FLOAT}`);
      const figure = page.locator(".tlr-section-figure");
      const caption = figure.locator("figcaption.tlr-section-figure-caption");
      await expect(caption).toHaveText(CAPTION);
      const img = (await figure.locator("img").boundingBox())!;
      const cap = (await caption.boundingBox())!;
      if (name === "desktop") expect(Math.abs(img.width - 400)).toBeLessThanOrEqual(1); // the float
      expect(cap.y).toBeGreaterThanOrEqual(img.y + img.height - 1);
      expect(Math.abs(cap.width - img.width), "the caption's width is the picture's").toBeLessThanOrEqual(1);
      expect(Math.abs(cap.x - img.x)).toBeLessThanOrEqual(1);
      const voice = (sel: string) =>
        page.locator(sel).first().evaluate((el) => {
          const s = getComputedStyle(el);
          return [s.fontFamily, s.fontSize, s.lineHeight, s.color, s.textAlign].join(" | ");
        });
      expect(await voice("figcaption.tlr-section-figure-caption")).toBe(await voice(".tlr-image-caption"));
      await figure.screenshot({ path: info.outputPath(`0372-${name}.png`) });
    });
  }

  test("edited in place, typed key by key, saved with the page", async ({ page }) => {
    test.setTimeout(90000);
    await page.goto(`/workbench/${FLOAT}/content`);
    const figure = page.getByRole("group", { name: "Floated image: A plate" });
    await expect(figure.locator("figcaption")).toHaveText(CAPTION);
    await figure.click();
    const field = page.getByRole("textbox", { name: "Image caption" });
    await expect(field).toHaveValue(CAPTION);
    await field.fill("");
    // Key by key, as an author types: each space must survive the keystroke after it (cold review B1).
    await field.pressSequentially("Edited in place, word by word.");
    await expect(field).toHaveValue("Edited in place, word by word.");
    const put = page.waitForResponse(
      (r) => r.request().method() === "PUT" && r.url().includes(`/workbench/${FLOAT}`),
    );
    await page.getByRole("link", { name: "Page", exact: true }).click();
    expect((await put).ok()).toBe(true);
    const stored = await (await page.request.get(`/api/pages/${FLOAT}?preview=1`)).json();
    const section = (stored.blocks as Array<{ type: string; image?: { caption?: string } }>).find(
      (b) => b.type === "section",
    );
    expect(section?.image?.caption).toBe("Edited in place, word by word.");
    await page.goto(`/${FLOAT}`);
    await expect(page.locator("figcaption.tlr-section-figure-caption")).toHaveText(
      "Edited in place, word by word.",
    );
  });
});
