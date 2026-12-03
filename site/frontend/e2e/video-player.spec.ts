/**
 * THE VIDEO PLAYER, AS A PRIMITIVE (BLOCKS-12 / ADR-0035, BACKLOG-0366, BACKLOG-0367).
 *
 * The single player is the foundation the next rounds of video work build on (John, 2026-10-05:
 * "a simple solid foundation … a fucking flawless primitive"). Until this file nothing in a real
 * browser held it: ADR-0035's own guarantee, that nothing third-party loads before the click, had no
 * spec on this tree. Each test below pins one property, so a later round that breaks one fails here
 * by name.
 *
 *   rest      — the published block is a facade: no iframe, no YouTube byte; a cover means no ytimg
 *   play      — one click (or Enter) swaps in ONE youtube-nocookie iframe, autoplay, origin set,
 *               titled with the film, focused, in the same box (no layout shift)
 *   width     — 0366: never wider than the 720px measure, centred, on a page opened to 1100px;
 *               the column's width on a phone
 *   cover     — 0367: the author's cover, fetched at the rung the screen needs (900 / 1600 / 1600)
 *   form      — Jony's rulings: h2 title, square black frame, one caption voice with the image
 *               block, a 64px chip that comes forward by contrast and never scales, a visible
 *               focus ring, the whole frame the hit area
 *   editor    — 0367: Add a cover → preview → autosave → reload keeps it → Clear returns the poster
 *               (in the block's one panel, "Edit video", since BACKLOG-0435)
 *   a11y      — axe, no serious violations
 *
 * Hermetic: its own pages, rewritten in beforeAll. Network assertions read real requests
 * (`page.on("request")`), never markup alone: a srcset is the browser's choice, not ours.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  expect,
  test,
  type APIRequestContext,
  type Browser,
  type Page,
  type Request,
} from "@playwright/test";

import { expectNoSeriousA11yViolations } from "./axe";

const YT_ID = "dQw4w9WgXcQ";
const TITLE = "Solar estimation web app";
const CAPTION = "Repower, 2017: the quote builder, start to finish.";
const BARE_SLUG = "e2e-video-bare"; // the facade on YouTube's poster, alone on the page
const COVER_SLUG = "e2e-video-cover"; // the same film with the author's cover
const EDIT_SLUG = "e2e-video-edit"; // the editor's own page (PQ-7: no shared persistence)
const IMAGE_SLUG = "e2e-video-beside-image"; // the film beside an image block: one vocabulary
const COVER_JPG = readFileSync(
  fileURLToPath(new URL("./fixtures/video-cover-1920x1080.jpg", import.meta.url)),
);

const THIRD_PARTY = /youtube\.com|youtube-nocookie\.com|ytimg\.com|googlevideo\.com/;

async function upload(request: APIRequestContext, tag: string): Promise<string> {
  const res = await request.post("/api/media", {
    multipart: {
      file: { name: `${tag}.jpg`, mimeType: "image/jpeg", buffer: COVER_JPG },
      name: `${tag}-${Date.now()}.jpg`,
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  return (await res.json()).id as string;
}

/** Create (or reset) a private, published Blocks page holding exactly these blocks. */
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

const video = (extra: Record<string, unknown> = {}) => ({
  type: "video",
  youtube_id: YT_ID,
  title: TITLE,
  caption: CAPTION,
  ...extra,
});

/** A visitor's page: no session, the given screen. Every request it makes is recorded. */
async function visitor(
  browser: Browser,
  width: number,
  deviceScaleFactor = 1,
): Promise<{ page: Page; requests: Request[]; close: () => Promise<void> }> {
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    viewport: { width, height: 900 },
    deviceScaleFactor,
  });
  const page = await context.newPage();
  const requests: Request[] = [];
  page.on("request", (r) => requests.push(r));
  return { page, requests, close: () => context.close() };
}

let coverId = "";

test.beforeAll(async ({ request }) => {
  coverId = await upload(request, "e2e-video-cover");
  await putPage(request, BARE_SLUG, [video()]);
  await putPage(request, COVER_SLUG, [video({ cover_media_id: coverId })]);
  await putPage(request, IMAGE_SLUG, [
    { type: "image", media_id: coverId, alt: "A test frame", caption: "An image caption." },
    video({ cover_media_id: coverId }),
  ]);
});

test.describe("rest — a facade until the visitor asks", () => {
  test("no iframe and no YouTube byte at rest; the poster is YouTube's cookieless image", async ({ browser }) => {
    const v = await visitor(browser, 1280);
    await v.page.goto(`/${BARE_SLUG}`);
    await v.page.waitForLoadState("networkidle");
    await expect(v.page.locator(".tlr-video-iframe")).toHaveCount(0);
    await expect(v.page.locator("iframe")).toHaveCount(0);
    const third = v.requests.map((r) => r.url()).filter((u) => THIRD_PARTY.test(u));
    // The only third-party request is the poster, and it is the image host, not the player's.
    expect(third.every((u) => u.startsWith(`https://i.ytimg.com/vi/${YT_ID}/`)), third.join("\n")).toBe(true);
    await v.close();
  });

  test("with a cover, nothing at all reaches YouTube at rest", async ({ browser }) => {
    const v = await visitor(browser, 1280);
    await v.page.goto(`/${COVER_SLUG}`);
    await v.page.waitForLoadState("networkidle");
    const third = v.requests.map((r) => r.url()).filter((u) => THIRD_PARTY.test(u));
    expect(third, third.join("\n")).toEqual([]);
    await expect(v.page.locator(".tlr-video-poster")).toHaveAttribute("src", new RegExp(coverId));
    await v.close();
  });
});

test.describe("play — one gesture, one player", () => {
  test("a click swaps in one nocookie iframe in the same box, titled with the film, focused", async ({ browser }) => {
    const v = await visitor(browser, 1280);
    await v.page.goto(`/${COVER_SLUG}`);
    const frame = v.page.locator(".tlr-video-frame");
    const before = await frame.boundingBox();
    await v.page.getByRole("button", { name: `Play video: ${TITLE}` }).click();
    const iframe = v.page.locator(".tlr-video-iframe");
    await expect(iframe).toHaveCount(1);
    const src = (await iframe.getAttribute("src")) ?? "";
    expect(src.startsWith(`https://www.youtube-nocookie.com/embed/${YT_ID}?autoplay=1&origin=`)).toBe(true);
    expect(src).not.toContain("enablejsapi"); // with the JS API on, autoplay is ignored (ADR-0035)
    await expect(iframe, "the frame names the film, not the act of pressing play").toHaveAttribute("title", TITLE);
    await expect(iframe).toHaveAttribute("sandbox", /allow-scripts.*allow-same-origin.*allow-presentation/);
    await expect(iframe).toBeFocused();
    expect(await frame.boundingBox(), "no layout shift").toEqual(before);
    await expect(v.page.getByRole("button", { name: /play video/i })).toHaveCount(0);
    await v.close();
  });

  test("Enter on the focused button plays, the same as a click", async ({ browser }) => {
    const v = await visitor(browser, 1280);
    await v.page.goto(`/${COVER_SLUG}`);
    const play = v.page.getByRole("button", { name: `Play video: ${TITLE}` });
    await play.focus();
    await v.page.keyboard.press("Enter");
    await expect(v.page.locator(".tlr-video-iframe")).toHaveCount(1);
    await v.close();
  });
});

test.describe("width — 0366, the reading measure on any page", () => {
  for (const width of [1280, 1440]) {
    test(`at ${width}px the frame is at most 720px and centred in its column`, async ({ browser }) => {
      const v = await visitor(browser, width);
      await v.page.goto(`/${BARE_SLUG}`);
      const frame = (await v.page.locator(".tlr-video-frame").boundingBox())!;
      const column = (await v.page.locator(".tlr-page-column").boundingBox())!;
      expect(frame.width).toBeLessThanOrEqual(720);
      expect(frame.width, "still the full measure, not shrunk").toBeGreaterThan(700);
      const left = frame.x - column.x;
      const right = column.x + column.width - (frame.x + frame.width);
      expect(Math.abs(left - right), `left ${left} right ${right}`).toBeLessThanOrEqual(1);
      expect(frame.height / frame.width).toBeCloseTo(9 / 16, 2);
      await v.close();
    });
  }

  test("at 390px the frame fills the content column, as before", async ({ browser }) => {
    const v = await visitor(browser, 390);
    await v.page.goto(`/${BARE_SLUG}`);
    const frame = (await v.page.locator(".tlr-video-frame").boundingBox())!;
    const figure = (await v.page.locator(".tlr-video").boundingBox())!;
    expect(Math.abs(frame.width - figure.width)).toBeLessThanOrEqual(1);
    expect(frame.width).toBeGreaterThan(330);
    await v.close();
  });
});

test.describe("cover — 0367, the rung the screen needs", () => {
  const cases: Array<[number, number, number]> = [
    [1280, 1, 900],
    [1280, 2, 1600],
    [390, 3, 1600],
  ];
  for (const [width, dpr, want] of cases) {
    test(`${width}px at ${dpr}x fetches the ${want} rendition`, async ({ browser }) => {
      const v = await visitor(browser, width, dpr);
      await v.page.goto(`/${COVER_SLUG}`);
      const poster = v.page.locator(".tlr-video-poster");
      await expect(poster).toBeVisible();
      await expect.poll(() => poster.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
      const current = await poster.evaluate((img: HTMLImageElement) => img.currentSrc);
      expect(current).toContain(`/api/media/${coverId}?w=${want}`);
      const fetched = v.requests.map((r) => r.url()).filter((u) => u.includes(`/api/media/${coverId}`));
      expect(fetched, "one rendition, not every rung").toHaveLength(1);
      await v.close();
    });
  }
});

test.describe("form — Jony's rulings, measured", () => {
  test("h2 title, square black frame, the image block's caption voice", async ({ browser }) => {
    const v = await visitor(browser, 1280);
    await v.page.goto(`/${IMAGE_SLUG}`);
    await expect(v.page.getByRole("heading", { level: 2, name: TITLE })).toBeVisible();
    const frame = v.page.locator(".tlr-video-frame");
    expect(await frame.evaluate((el) => getComputedStyle(el).borderRadius)).toBe("0px");
    expect(await frame.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(0, 0, 0)");
    const voice = (sel: string) =>
      v.page.locator(sel).evaluate((el) => {
        const s = getComputedStyle(el);
        return [s.fontFamily, s.fontSize, s.lineHeight, s.color, s.textAlign].join(" | ");
      });
    expect(await voice(".tlr-video-caption")).toBe(await voice(".tlr-image-caption"));
    await v.close();
  });

  test("a 64px chip that comes forward by contrast and never scales; the frame is the hit area", async ({ browser }) => {
    const v = await visitor(browser, 1280);
    await v.page.goto(`/${COVER_SLUG}`);
    const chip = v.page.locator(".tlr-video-play-glyph");
    const box = (await chip.boundingBox())!;
    expect(box.width).toBe(64);
    expect(box.height).toBe(64);
    const rest = await chip.evaluate((el) => getComputedStyle(el).backgroundColor);
    const play = v.page.locator(".tlr-video-play");
    await play.hover();
    await expect.poll(() => chip.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(rest);
    expect((await chip.boundingBox())!.width, "no scale nudge on hover").toBe(64);
    expect(await play.boundingBox()).toEqual(await v.page.locator(".tlr-video-frame").boundingBox());
    await v.close();
  });

  test("keyboard focus shows a 2px ring on the frame", async ({ browser }) => {
    const v = await visitor(browser, 1280);
    await v.page.goto(`/${COVER_SLUG}`);
    const play = v.page.locator(".tlr-video-play");
    // Reach it by the keyboard, so :focus-visible is what a keyboard user gets.
    for (let i = 0; i < 40 && !(await play.evaluate((el) => el === document.activeElement)); i++) {
      await v.page.keyboard.press("Tab");
    }
    await expect(play).toBeFocused();
    const ring = await play.evaluate((el) => {
      const s = getComputedStyle(el);
      return { style: s.outlineStyle, width: s.outlineWidth };
    });
    expect(ring).toEqual({ style: "solid", width: "2px" });
    await v.close();
  });

  test("Jony's screenshots: desktop and phone, at rest", async ({ browser }, info) => {
    for (const [name, width] of [["desktop", 1280], ["phone", 390]] as const) {
      const v = await visitor(browser, width, 2);
      await v.page.goto(`/${IMAGE_SLUG}`);
      await v.page.locator(".tlr-video").scrollIntoViewIfNeeded();
      await v.page.locator(".tlr-video").screenshot({ path: info.outputPath(`video-player-${name}.png`) });
      await v.close();
    }
  });
});

test.describe("editor — 0367, the author's cover", () => {
  test.beforeEach(async ({ page }) => {
    test.setTimeout(90000);
    // 0396: a video the editor will save has its description and upload date.
    await putPage(page.request, EDIT_SLUG, [video({ description: "The quote builder, start to finish.", upload_date: "2026-10-16" })]);
  });

  test("Add a cover → preview → saved → reload keeps it → Clear returns YouTube's poster", async ({ page }) => {
    const content = `/workbench/${EDIT_SLUG}/content`;
    // The editor saves through its own route when the author leaves the tab (save-on-leave, the
    // image block spec's pattern): the browser PUTs /workbench/<slug>, and the route writes the API.
    const leaveAndSave = async () => {
      const put = page.waitForResponse(
        (r) => r.request().method() === "PUT" && r.url().includes(`/workbench/${EDIT_SLUG}`),
      );
      await page.getByRole("link", { name: "Page", exact: true }).click();
      expect((await put).ok()).toBe(true);
    };
    const storedCover = async () => {
      const stored = await (await page.request.get(`/api/pages/${EDIT_SLUG}?preview=1`)).json();
      const block = (stored.blocks as Array<{ type: string; cover_media_id?: string | null }>).find(
        (b) => b.type === "video",
      );
      return block?.cover_media_id ?? null;
    };

    // BACKLOG-0435: the cover is set in the block's one panel ("Edit video"); the block shows it.
    const editVideo = async () => {
      await page.getByRole("button", { name: "Edit video", exact: true }).click();
      const panel = page.getByRole("dialog", { name: "Video" });
      await expect(panel).toBeVisible();
      return panel;
    };
    await page.goto(content);
    const preview = page.locator(".tlr-video-preview .tlr-video-poster");
    await expect(preview).toHaveAttribute("src", /i\.ytimg\.com/);
    let panel = await editVideo();
    await panel.getByRole("button", { name: "Add a cover" }).click();
    const picker = page.getByRole("listbox", { name: /choose an image from the library/i });
    await expect(picker).toBeVisible();
    await picker.getByRole("option").first().click();
    const use = page.getByRole("button", { name: /use image/i });
    if (await use.isVisible()) await use.click();
    await expect(preview).toHaveAttribute("src", /\/api\/media\/.+\?w=900/);
    await expect(panel.getByRole("button", { name: "Change cover" })).toBeVisible();
    await page.keyboard.press("Escape");
    await leaveAndSave();
    const chosen = await storedCover();
    expect(chosen, "the cover reached the page").toBeTruthy();

    await page.goto(content);
    await expect(page.locator(".tlr-video-preview .tlr-video-poster")).toHaveAttribute(
      "src",
      new RegExp(`/api/media/${chosen}`),
    );

    panel = await editVideo();
    await panel.getByRole("button", { name: "Clear cover" }).click();
    await expect(page.locator(".tlr-video-preview .tlr-video-poster")).toHaveAttribute("src", /i\.ytimg\.com/);
    await expect(panel.getByRole("button", { name: "Add a cover" })).toBeVisible();
    await page.keyboard.press("Escape");
    await leaveAndSave();
    expect(await storedCover(), "removing the cover clears it").toBeNull();
  });
});

test.describe("a11y", () => {
  test("the published player has no serious axe violations, at rest", async ({ browser }) => {
    const v = await visitor(browser, 1280);
    await v.page.goto(`/${IMAGE_SLUG}`);
    await expectNoSeriousA11yViolations(v.page);
    await v.close();
  });
});
