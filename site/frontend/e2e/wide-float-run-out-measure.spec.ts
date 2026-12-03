/**
 * BACKLOG-0373 — run-out prose in a wide float Section returns to the reading measure.
 *
 * A Section with a floated image (and no `keep_narrow`) opens the page to the wide column
 * (`.tlr-layout-wide`). Beside the float the prose is narrowed by the picture; once it clears
 * the picture, on v1.0.4 it set at the full wide column — about 150 characters a line at 1280 on
 * the RSB hub's mind-body section (Jony, rsb-104). The rule (story AC): the text column never
 * exceeds `$tlr-measure`; the float sits beside it in the wide column, so the Section still reads
 * wide. `keep_narrow` is unchanged, and at 375 nothing changes.
 *
 * Measured on the LINES, not the box: a Range's client rects give each line's real extent, so
 * the assertion is the line length a reader sees.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const MEASURE = 720; // the house taste's $tlr-measure
const RIGHT = "e2e-0373-float-right";
const LEFT = "e2e-0373-float-left";
const NARROW = "e2e-0373-keep-narrow";
const JPG = readFileSync(
  fileURLToPath(new URL("./fixtures/video-cover-1920x1080.jpg", import.meta.url)),
);
const LONG =
  "And one that isn't in the table: singing, which a small trial found eased the low mood " +
  "that can come with the change, alongside the breathing and the walking that cost nothing. ";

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

const floatSection = (media: string, placement: string, keepNarrow = false) => ({
  type: "section",
  keep_narrow: keepNarrow,
  headline: { type: "h2", inlines: [{ text: "Mind and body" }] },
  image: { type: "figure", media_id: media, alt: "A plate", placement, float_width: 400 },
  content: [
    { type: "p", inlines: [{ text: LONG.repeat(2) }] },
    { type: "ul", items: [{ inlines: [{ text: "Singing" }] }, { inlines: [{ text: "Walking" }] }] },
    { type: "p", inlines: [{ text: LONG.repeat(4) }] },
    { type: "p", inlines: [{ text: LONG.repeat(4) }] },
  ],
});

/** Every rendered line of the section's paragraphs, with whether it sits beside the float. */
async function lines(page: Page) {
  return page.locator(".tlr-section--has-image").first().evaluate((section) => {
    const fig = section.querySelector(".tlr-section-figure")!.getBoundingClientRect();
    const out: { left: number; right: number; width: number; beside: boolean }[] = [];
    for (const p of Array.from(section.querySelectorAll(":scope > p"))) {
      const range = document.createRange();
      range.selectNodeContents(p);
      // Group the run rects by line (same top), then take each line's full extent.
      const byTop = new Map<number, { left: number; right: number }>();
      for (const r of Array.from(range.getClientRects())) {
        if (r.width === 0) continue;
        const key = Math.round(r.top);
        const cur = byTop.get(key);
        byTop.set(key, cur ? { left: Math.min(cur.left, r.left), right: Math.max(cur.right, r.right) } : { left: r.left, right: r.right });
      }
      for (const [top, l] of byTop) {
        out.push({ ...l, width: l.right - l.left, beside: top < fig.bottom });
      }
    }
    return { fig: { left: fig.left, right: fig.right }, col: section.getBoundingClientRect(), lines: out };
  });
}

test.describe("BACKLOG-0373 — run-out prose returns to the measure", () => {
  test.beforeAll(async ({ request }) => {
    const up = await request.post("/api/media", {
      multipart: { file: { name: "plate.jpg", mimeType: "image/jpeg", buffer: JPG }, name: `plate-${Date.now()}.jpg` },
    });
    expect(up.status(), await up.text()).toBe(201);
    const media = (await up.json()).id as string;
    await putPage(request, RIGHT, [floatSection(media, "float-right")]);
    await putPage(request, LEFT, [floatSection(media, "float-left")]);
    await putPage(request, NARROW, [floatSection(media, "float-right", true)]);
  });

  for (const [slug, side] of [[RIGHT, "right"], [LEFT, "left"]] as const) {
    test(`1280, float ${side}: no line past the measure; the float keeps the wide column`, async ({ page }, info) => {
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto(`/${slug}`);
      const m = await lines(page);
      const runOut = m.lines.filter((l) => !l.beside);
      const beside = m.lines.filter((l) => l.beside);
      expect(runOut.length, "the prose outruns the picture").toBeGreaterThan(2);
      expect(beside.length, "some prose sits beside the picture").toBeGreaterThan(2);
      const longest = Math.max(...runOut.map((l) => l.width));
      expect(longest, `longest run-out line ${Math.round(longest)}px`).toBeLessThanOrEqual(MEASURE + 1);
      // The Section still reads wide: it fills the opened column and the picture sits at its edge.
      expect(m.col.width).toBeGreaterThan(1000);
      if (side === "right") expect(Math.abs(m.fig.right - m.col.right)).toBeLessThanOrEqual(1);
      else expect(Math.abs(m.fig.left - m.col.left)).toBeLessThanOrEqual(1);
      // Beside the picture, the prose keeps the room it had (column - float - gap = 684 at 1280).
      expect(Math.max(...beside.map((l) => l.width))).toBeGreaterThan(600);
      // ONE text edge (Jony): the run-out lines do not step back under the picture, so the float
      // sits outside the text column the whole way down.
      if (side === "right") {
        expect(Math.max(...runOut.map((l) => l.right))).toBeLessThanOrEqual(m.fig.left);
      } else {
        expect(Math.min(...runOut.map((l) => l.left))).toBeGreaterThanOrEqual(Math.min(...beside.map((l) => l.left)) - 1);
      }
      // A list beside the picture is its own formatting context: it sits next to the float,
      // never under it, and its text column is the measure too.
      const list = (await page.locator(".tlr-section--has-image > ul").boundingBox())!;
      expect(list.width).toBeLessThanOrEqual(MEASURE);
      if (side === "right") expect(list.x + list.width).toBeLessThanOrEqual(m.fig.left);
      else expect(list.x).toBeGreaterThanOrEqual(m.fig.right);
      await page.locator(".tlr-section--has-image").screenshot({ path: info.outputPath(`0373-${side}.png`) });
    });
  }

  test("keep_narrow is unchanged: the whole Section sits at the measure", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/${NARROW}`);
    const box = (await page.locator(".tlr-section--keep-narrow").boundingBox())!;
    expect(box.width).toBeLessThanOrEqual(MEASURE);
  });

  test("375: nothing changes, the prose fills the phone column", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(`/${LEFT}`);
    const [section, para] = await Promise.all([
      page.locator(".tlr-section--has-image").boundingBox(),
      page.locator(".tlr-section--has-image > p").first().boundingBox(),
    ]);
    expect(Math.abs(para!.width - section!.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(para!.x - section!.x)).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  });
});
