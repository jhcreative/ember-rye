/**
 * BACKLOG-0379 — the Video editor's link is readable; BACKLOG-0435 — the single Video block edits
 * like a gallery film, cover-first, in one side panel.
 *
 * The block is its published composition with one util link, "Edit video", on its title row; the
 * frame opens the same panel. The panel (ItemPanel) pins the film as it publishes and Change /
 * Clear cover, and its fields are full-width rows in reading order: YouTube link, Title, Caption
 * (0379's three), then Description and Upload date (BACKLOG-0396).
 *
 * 0379's defect, kept fixed: the link field holds the whole pasted URL, not the 11-character id it
 * parses to, so it was cut to "https://youtu" when it shared a line with the title (John,
 * 2026-10-05, at 790px). A whole youtu.be or youtube.com/watch link fits its field without
 * scrolling it, wherever the panel is wider than a phone.
 *
 * WHAT IS MEASURED: the input's content box (its width less padding and border) against the
 * URL's own text width in the input's computed font (a canvas measureText), and the browser's
 * own verdict: an input whose text overflows scrolls, so its scrollWidth passes its clientWidth.
 *
 * Hermetic: its own page, reset before each test (PQ-7).
 */
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";

import { expectNoSeriousA11yViolations } from "./axe";

const SLUG = "e2e-video-editor-fields";
const YT_ID = "dQw4w9WgXcQ";
const LINKS = [`https://youtu.be/${YT_ID}`, `https://www.youtube.com/watch?v=${YT_ID}`];
const TOLD = { description: "A film about the work.", upload_date: "2026-10-16" };

async function putPage(request: APIRequestContext) {
  const existing = await request.get(`/api/pages/${SLUG}?preview=1`);
  if (existing.status() === 404) {
    const created = await request.post("/api/pages", {
      data: { slug: SLUG, title: SLUG, html: "", js: "", scss: "", nav_area: "private" },
    });
    expect(created.ok(), await created.text()).toBeTruthy();
  }
  const put = await request.put(`/api/pages/${SLUG}`, {
    data: {
      title: SLUG, html: "", js: "", scss: "", content_mode: "blocks", status: "published",
      blocks: [{ type: "video", youtube_id: YT_ID, title: "A film", caption: "A caption.", ...TOLD }],
    },
  });
  expect(put.ok(), await put.text()).toBeTruthy();
}

/** The input's content-box width and the text width of its value, in its own font. */
async function fit(panel: Locator, label: string) {
  return panel.getByRole("textbox", { name: label, exact: true }).evaluate((el) => {
    const input = el as HTMLInputElement;
    const s = getComputedStyle(input);
    const ctx = document.createElement("canvas").getContext("2d")!;
    ctx.font = s.font;
    const pad = parseFloat(s.paddingLeft) + parseFloat(s.paddingRight);
    return {
      content: input.clientWidth - pad,
      text: ctx.measureText(input.value).width,
      scrolls: input.scrollWidth > input.clientWidth,
    };
  });
}

/** The panel slides in by transform; a box read mid-slide is a box that is still moving (Tier 3,
 *  2026-10-17: rows "81px off the column" were the panel arriving). Measure once it has settled. */
async function settled(panel: Locator): Promise<Locator> {
  await expect(panel).toBeVisible();
  await expect
    .poll(() => panel.evaluate((el) => getComputedStyle(el).transform), { message: "the panel has slid in" })
    .toMatch(/^(none|matrix\(1, 0, 0, 1, 0, 0\))$/);
  return panel;
}

/** Open the block's one panel from its title row. */
async function editVideo(page: Page, scope: Locator = page.locator("body")): Promise<Locator> {
  await scope.locator(".tlr-video-editor-head").getByRole("button", { name: "Edit video", exact: true }).click();
  // Each Video block has its own panel; the one just closed is still sliding out for a moment.
  return settled(page.getByRole("dialog", { name: "Video" }).and(page.locator("dialog[open]")));
}

test.describe("BACKLOG-0435 — cover-first; the panel's fields are full-width rows, in reading order", () => {
  test.beforeEach(async ({ page }) => {
    test.setTimeout(60000);
    await putPage(page.request);
  });

  for (const vp of [
    { width: 1440, height: 900 },
    { width: 1280, height: 720 },
    { width: 790, height: 900 }, // 0379's own measure
    { width: 390, height: 844 },
  ]) {
    test(`${vp.width}×${vp.height}: the block, the panel, five rows; a whole link fits where the panel can hold it`, async ({
      page,
    }, info) => {
      await page.setViewportSize(vp);
      await page.goto(`/workbench/${SLUG}/content`);
      const block = page.locator(".tlr-video-editor");
      // AC-1: the composition only — no field under it — with Edit video on the title row.
      await expect(block.locator(".tlr-video-preview .tlr-video-poster")).toHaveAttribute("src", new RegExp(YT_ID));
      await expect(block.getByRole("textbox")).toHaveCount(0);
      const head = (await block.getByRole("button", { name: "Edit video", exact: true }).boundingBox())!;
      const title = (await block.getByRole("heading", { name: "A film" }).boundingBox())!;
      expect(Math.abs(head.y + head.height / 2 - (title.y + title.height / 2)), "Edit video rides the title row").toBeLessThan(
        title.height,
      );

      // The frame opens the same panel as the link (AC-1).
      await block.getByRole("button", { name: "Edit video: A film" }).click();
      const panel = await settled(page.getByRole("dialog", { name: "Video" }));
      await expect(panel.getByRole("button", { name: "Add a cover" })).toBeVisible();

      const fields = [
        panel.getByRole("textbox", { name: "YouTube link", exact: true }),
        panel.getByRole("textbox", { name: "Title", exact: true }),
        panel.getByRole("textbox", { name: "Caption", exact: true }),
        panel.getByRole("textbox", { name: "Description", exact: true }),
        panel.getByLabel("Upload date", { exact: true }),
      ];
      await expect(fields[4]).toHaveValue(TOLD.upload_date);

      // 0379's defect itself: a whole link fits its field (red on v1.0.4, "https://youtu").
      for (const link of LINKS) {
        await fields[0].fill(link);
        if (vp.width >= 790) {
          const m = await fit(panel, "YouTube link");
          expect(m.content, `${link}: the field's ${m.content}px holds its ${m.text.toFixed(1)}px of text`).toBeGreaterThanOrEqual(
            m.text,
          );
          expect(m.scrolls, `${link}: the field does not scroll`).toBe(false);
        }
        // A valid link is no error, and the preview still parses it.
        await expect(panel.getByText("That doesn't look like a YouTube link.", { exact: false })).toHaveCount(0);
        await expect(block.locator(".tlr-video-preview .tlr-video-poster")).toHaveAttribute("src", new RegExp(YT_ID));
      }

      // Five rows, each the panel column's full width, in reading order, no two sharing a line.
      const boxes = [];
      for (const f of fields) boxes.push((await f.boundingBox())!);
      for (const [i, b] of boxes.entries()) {
        expect(Math.abs(b.x - boxes[0].x), `row ${i + 1} starts at the column's edge`).toBeLessThanOrEqual(1);
        expect(Math.abs(b.width - boxes[0].width), `row ${i + 1} is the column's width`).toBeLessThanOrEqual(1);
        if (i > 0) expect(b.y, `row ${i + 1} is below row ${i}`).toBeGreaterThanOrEqual(boxes[i - 1].y + boxes[i - 1].height);
      }
      const panelBox = (await panel.boundingBox())!;
      expect(boxes[0].width, "a row is the panel's width less its gutters, not a lone field's 300px").toBeGreaterThan(
        panelBox.width - 64,
      );
      expect(await fields[2].evaluate((el) => (el as HTMLTextAreaElement).rows)).toBe(2);

      await expectNoSeriousA11yViolations(page, "dialog[open]");
      await page.screenshot({ path: info.outputPath(`0435-${vp.width}.png`) });

      // Validation is unchanged: a link that is not YouTube's says why.
      await fields[0].fill("https://example.com/not-a-video");
      await expect(
        panel.getByText("That doesn't look like a YouTube link. Paste a youtube.com, youtu.be or Shorts URL."),
      ).toBeVisible();
    });
  }
});

// 0393 cold review L-12: "Video" became "Video or Gallery → Single video", and nothing added a
// single video through the panel any more. This one does, and the link reads back as its id.
test("0393: + Panel → Video or Gallery → Single video adds the single player", async ({ page }) => {
  test.setTimeout(60000);
  await putPage(page.request);
  await page.goto(`/workbench/${SLUG}/content`);
  await expect(page.locator(".tlr-video-editor")).toHaveCount(1);
  await page.getByRole("button", { name: /\+\s*panel/i }).first().click();
  await page.getByRole("tab", { name: "Media" }).click(); // BACKLOG-0349
  await page.getByRole("button", { name: /^video or gallery/i }).click();
  await page.getByRole("button", { name: /^single video/i }).click();
  await expect(page.locator(".tlr-video-editor")).toHaveCount(2);
  // The new one, wherever the panel put it, is born empty: its link field too. (Red before the
  // L-8 fix: the stack keys blocks by place, and the editor above kept the old video's link.)
  const editors = page.locator(".tlr-video-editor");
  const born = await editors.evaluateAll((els) => els.map((e) => !!e.querySelector(".tlr-video-frame[data-empty]")));
  expect(born.filter(Boolean)).toHaveLength(1);
  const added = editors.nth(born.indexOf(true));
  const kept = editors.nth(born.indexOf(false));

  let panel = await editVideo(page, kept);
  await expect(panel.getByRole("textbox", { name: "YouTube link", exact: true })).toHaveValue(YT_ID);
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog[open]")).toHaveCount(0);

  panel = await editVideo(page, added);
  const link = panel.getByRole("textbox", { name: "YouTube link", exact: true });
  await expect(link).toHaveValue("");
  // 0396: a new video is born with today's date; the description is the author's to write.
  await expect(panel.getByLabel("Upload date", { exact: true })).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);
  await link.fill(LINKS[1]);
  await expect(panel.getByText(`Saves as ${YT_ID}`)).toBeVisible(); // point #4's read-back
  await expect(panel.getByText("Add a description to save this film.")).toBeVisible();
});

// BACKLOG-0405 (John, 2026-10-09, live on both sites: "blank white … can't add any kind of video";
// "it's scrolled to the bottom when there is nothing to scroll, hiding controls at top"). On a
// laptop-height window the root list is taller than the panel, so reaching Video or Gallery means
// scrolling it; the step kept that scroll, and the short pick sat above the fold, Back with it.
// The parked root pane also kept the scroll height, so there was blank space to scroll into.
test("0405: a scrolled list → Video or Gallery opens at the top, nothing to scroll", async ({ page }) => {
  test.setTimeout(60000);
  await putPage(page.request);
  await page.setViewportSize({ width: 1440, height: 760 });
  await page.goto(`/workbench/${SLUG}/content`);
  await page.getByRole("button", { name: /\+\s*panel/i }).first().click();
  const panel = page.locator("dialog[open]");
  const body = panel.locator(".tlr-add-viewport").locator("xpath=..");
  await page.getByRole("tab", { name: "Media" }).click(); // BACKLOG-0349: the list no longer scrolls
  const step = panel.getByRole("button", { name: /^video or gallery/i });
  await step.click();
  await expect(panel.getByRole("button", { name: /^back/i })).toBeInViewport();
  await expect(panel.getByRole("button", { name: /^single video/i })).toBeInViewport();
  await expect(panel.getByRole("button", { name: /^video gallery/i })).toBeInViewport();
  const m = await body.evaluate((el) => ({ top: el.scrollTop, sh: el.scrollHeight, ch: el.clientHeight }));
  expect(m.top, "the step opens at its top").toBe(0);
  expect(m.sh, "no blank space below the two choices to scroll into").toBeLessThanOrEqual(m.ch);
  // Back returns to the list at its top, and a single video still adds.
  await panel.getByRole("button", { name: /^back/i }).click();
  await expect(panel.getByRole("button", { name: /^image or gallery/i })).toBeInViewport();
  await step.click();
  await panel.getByRole("button", { name: /^single video/i }).click();
  await expect(page.locator(".tlr-video-editor")).toHaveCount(2);
});
