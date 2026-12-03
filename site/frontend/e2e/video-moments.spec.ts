/**
 * BACKLOG-0498 — a Video block's start, key moments and the page's own `?t=`, in a real browser.
 *
 *   moments   — Done when 2: a row of real links under the player, reached by Tab, that start the
 *               nocookie player at the moment (`start=`), one gesture, in the same box
 *   no-js     — Done when 2: with JavaScript off each moment is a plain `?t=` link to this page
 *   page ?t=  — Done when 3: the page's own `?t=77` starts the player there; the block's own start
 *               holds without it; nothing reaches YouTube until the press (ADR-0035)
 *   shift     — PQ-33: the row is in the server's markup, so the page's layout shift is 0
 *   json-ld   — Done when 4, as published: duration, one Clip per moment, the transcript
 *   editor    — Done when 1, the editor's half: add two moments and a length, save, reload
 *   a11y      — axe, no serious violations
 *
 * Hermetic: its own pages, rewritten in beforeAll (PQ-7).
 */
import { expect, test, type APIRequestContext, type Browser, type Page, type Request } from "@playwright/test";

import { expectNoSeriousA11yViolations } from "./axe";

const YT_ID = "dQw4w9WgXcQ";
const TITLE = "Life Chain";
const SLUG = "e2e-video-moments";
const EDIT_SLUG = "e2e-video-moments-edit";
const THIRD_PARTY = /youtube\.com|youtube-nocookie\.com|googlevideo\.com/;

const moments = [
  { label: "Intro", seconds: 0 },
  { label: "The chain begins", seconds: 77 },
  { label: "Questions", seconds: 201 },
];

const video = (extra: Record<string, unknown> = {}) => ({
  type: "video",
  youtube_id: YT_ID,
  title: TITLE,
  description: "Heather's talk on the Life Chain.",
  upload_date: "2026-11-01",
  ...extra,
});

const transcriptSection = {
  type: "section",
  anchor: "transcript",
  headline: { type: "h2", inlines: [{ text: "Transcript" }] },
  content: [{ type: "p", inlines: [{ text: "Welcome to the Life Chain." }] }],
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

async function visitor(
  browser: Browser,
  opts: { javaScriptEnabled?: boolean; width?: number } = {},
): Promise<{ page: Page; requests: Request[]; close: () => Promise<void> }> {
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    viewport: { width: opts.width ?? 1280, height: 900 },
    javaScriptEnabled: opts.javaScriptEnabled ?? true,
  });
  const page = await context.newPage();
  const requests: Request[] = [];
  page.on("request", (r) => requests.push(r));
  return { page, requests, close: () => context.close() };
}

test.beforeAll(async ({ request }) => {
  await putPage(request, SLUG, [
    video({ start: 12, duration: 272, moments, transcript_anchor: "transcript" }),
    transcriptSection,
  ]);
});

test.describe("moments — real links that start the player there", () => {
  test("Tab reaches each moment; Enter on one plays from its second, in the same box", async ({ browser }) => {
    const v = await visitor(browser);
    await v.page.goto(`/${SLUG}`);
    const row = v.page.getByRole("navigation", { name: `Key moments: ${TITLE}` });
    const links = row.getByRole("link");
    await expect(links).toHaveCount(3);
    await expect(links.nth(1)).toHaveAttribute("href", "?t=77");
    await expect(links.nth(1)).toHaveText("1:17 The chain begins");
    // Keyboard: the play button, then each moment in order.
    await v.page.getByRole("button", { name: `Play video: ${TITLE}` }).focus();
    await v.page.keyboard.press("Tab");
    await v.page.keyboard.press("Tab");
    await expect(links.nth(1)).toBeFocused();
    const frame = v.page.locator(".tlr-video-frame");
    const before = await frame.boundingBox();
    await v.page.keyboard.press("Enter");
    const iframe = v.page.locator(".tlr-video-iframe");
    await expect(iframe).toHaveCount(1);
    expect(await iframe.getAttribute("src")).toMatch(
      new RegExp(`^https://www\\.youtube-nocookie\\.com/embed/${YT_ID}\\?autoplay=1&start=77&origin=`),
    );
    expect(new URL(v.page.url()).search, "the press played in place, it didn't navigate").toBe("");
    expect(await frame.boundingBox(), "no layout shift").toEqual(before);
    // A second moment while the film plays restarts it there: one player, never two.
    await links.nth(2).click();
    await expect(iframe).toHaveCount(1);
    expect(await iframe.getAttribute("src")).toContain("&start=201&");
    await v.close();
  });

  test("a mouse press on a moment before play starts the film there too", async ({ browser }) => {
    const v = await visitor(browser);
    await v.page.goto(`/${SLUG}`);
    await v.page.getByRole("link", { name: "1:17 The chain begins" }).click();
    expect(await v.page.locator(".tlr-video-iframe").getAttribute("src")).toContain("&start=77&");
    await v.close();
  });

  test("the moments are 44px targets (PQ-25) and the row is axe clean", async ({ browser }) => {
    const v = await visitor(browser);
    await v.page.goto(`/${SLUG}`);
    for (const box of await v.page.locator(".tlr-video-moment").evaluateAll((els) =>
      els.map((e) => e.getBoundingClientRect().height),
    )) {
      expect(box).toBeGreaterThanOrEqual(44);
    }
    await expectNoSeriousA11yViolations(v.page);
    await v.close();
  });
});

test.describe("no-js — each moment is a plain ?t= link", () => {
  test("with JavaScript off, a moment navigates to this page at ?t=", async ({ browser }) => {
    const v = await visitor(browser, { javaScriptEnabled: false });
    await v.page.goto(`/${SLUG}`);
    await v.page.getByRole("link", { name: "1:17 The chain begins" }).click();
    await v.page.waitForURL((u) => u.search === "?t=77");
    expect(new URL(v.page.url()).pathname).toBe(`/${SLUG}`);
    await expect(v.page.getByRole("navigation", { name: `Key moments: ${TITLE}` })).toBeVisible();
    await v.close();
  });
});

test.describe("page ?t= — the Clip's url starts the player there", () => {
  test("?t=77: nothing loads at rest; the press plays from 77", async ({ browser }) => {
    const v = await visitor(browser);
    await v.page.goto(`/${SLUG}?t=77`);
    await v.page.waitForLoadState("networkidle");
    expect(v.requests.map((r) => r.url()).filter((u) => THIRD_PARTY.test(u))).toEqual([]);
    await v.page.getByRole("button", { name: `Play video: ${TITLE}, from 1:17` }).click();
    expect(await v.page.locator(".tlr-video-iframe").getAttribute("src")).toContain("&start=77&");
    await v.close();
  });

  test("without ?t=, the block's own start (0:12) holds", async ({ browser }) => {
    const v = await visitor(browser);
    await v.page.goto(`/${SLUG}`);
    await v.page.getByRole("button", { name: `Play video: ${TITLE}` }).click();
    expect(await v.page.locator(".tlr-video-iframe").getAttribute("src")).toContain("&start=12&");
    await v.close();
  });
});

test.describe("shift — PQ-33, the row reserves its space", () => {
  // The page header's own 1–3px font-swap shift (the eyebrow, the title, the nav; about 0.0001 on
  // every page, on v1.1.7 too) is BACKLOG-0523's, not this row's: a shift counts here unless EVERY
  // one of its sources sits in the page header. The page-wide figure rides along in the message,
  // so 0523 stays visible until it takes the header to 0 (found at the v1.1.8 Tier 3, 2026-11-30).
  test("nothing outside the page header shifts, at 1280 and 390", async ({ browser }) => {
    for (const width of [1280, 390]) {
      const v = await visitor(browser, { width });
      await v.page.addInitScript(() => {
        const HEADER = ".tlr-page-eyebrow, .tlr-page-title-display, .tlr-primary-nav, .tlr-site-header";
        const w = window as unknown as { __cls: number; __body: string[] };
        w.__cls = 0;
        w.__body = [];
        new PerformanceObserver((list) => {
          for (const e of list.getEntries() as unknown as {
            value: number;
            hadRecentInput: boolean;
            sources?: { node: Node | null }[];
          }[]) {
            if (e.hadRecentInput) continue;
            w.__cls += e.value;
            const els = (e.sources ?? []).map((s) =>
              s.node instanceof Element ? s.node : (s.node?.parentElement ?? null),
            );
            const outside = els.filter((el) => !el?.closest(HEADER));
            if (outside.length > 0 || els.length === 0)
              w.__body.push(`${e.value.toFixed(5)} ${outside.map((el) => `${el?.nodeName}.${el?.className}`).join(", ")}`);
          }
        }).observe({ type: "layout-shift", buffered: true });
      });
      await v.page.goto(`/${SLUG}?t=77`);
      await v.page.waitForLoadState("networkidle");
      const row = await v.page.locator(".tlr-video-moments").boundingBox();
      expect(row?.height, "the row is drawn from the server's markup").toBeGreaterThan(0);
      const { cls, body } = await v.page.evaluate(() => {
        const w = window as unknown as { __cls: number; __body: string[] };
        return { cls: w.__cls, body: w.__body };
      });
      expect(body, `shifts outside the page header at ${width} (page-wide CLS ${cls})`).toEqual([]);
      await v.close();
    }
  });
});

test.describe("json-ld — Done when 4, as published", () => {
  test("VideoObject states duration, a Clip per moment and the transcript", async ({ browser }) => {
    const v = await visitor(browser);
    await v.page.goto(`/${SLUG}`);
    const docs = (await v.page.locator('script[type="application/ld+json"]').allTextContents()).map((t) =>
      JSON.parse(t),
    );
    const node = docs.find((d) => d["@type"] === "VideoObject");
    expect(node, "a VideoObject").toBeTruthy();
    expect(node.duration).toBe("PT4M32S");
    expect(node.transcript).toBe("Welcome to the Life Chain.");
    expect(node.hasPart.map((c: { startOffset: number; endOffset?: number }) => [c.startOffset, c.endOffset])).toEqual([
      [0, 77],
      [77, 201],
      [201, 272],
    ]);
    for (const clip of node.hasPart) {
      expect(clip["@type"]).toBe("Clip");
      const url = new URL(clip.url, v.page.url());
      expect(url.pathname).toBe(`/${SLUG}`);
      expect(url.searchParams.get("t")).toBe(String(clip.startOffset));
    }
    await v.close();
  });
});

test.describe("editor — the timeline fields save", () => {
  test("Starts at, Length and two moments → saved on leave → stored in time order → reload reads back", async ({
    page,
  }) => {
    test.setTimeout(90000);
    await putPage(page.request, EDIT_SLUG, [video(), transcriptSection]);
    await page.goto(`/workbench/${EDIT_SLUG}/content`);
    await page.getByRole("button", { name: "Edit video", exact: true }).click();
    const panel = page.getByRole("dialog", { name: "Video" });
    await expect(panel).toBeVisible();
    await panel.getByLabel("Starts at", { exact: true }).first().fill("0:12");
    await panel.getByLabel("Length").fill("4:32");
    await panel.getByRole("button", { name: "Add a moment" }).click();
    await panel.getByRole("button", { name: "Add a moment" }).click();
    const rows = panel.getByRole("group", { name: /^Moment \d$/ });
    await rows.nth(0).getByLabel("Starts at").fill("3:21");
    await rows.nth(0).getByLabel("Name").fill("Questions");
    await rows.nth(1).getByLabel("Starts at").fill("1:7");
    await expect(rows.nth(1).getByText("Write a time like 1:17 or 1:02:03.")).toBeVisible();
    await rows.nth(1).getByLabel("Starts at").fill("1:17");
    await rows.nth(1).getByLabel("Name").fill("The chain begins");
    await panel.getByRole("combobox", { name: "Transcript" }).click();
    await page.getByRole("option", { name: "Transcript (#transcript)", exact: true }).click();
    // The editor's preview shows the row as the page will (PQ-23).
    await expect(page.locator(".tlr-video-preview .tlr-video-moment")).toHaveCount(2);
    await page.keyboard.press("Escape");
    const put = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes(`/workbench/${EDIT_SLUG}`));
    await page.getByRole("link", { name: "Page", exact: true }).click();
    expect((await put).ok()).toBe(true);
    const stored = await (await page.request.get(`/api/pages/${EDIT_SLUG}?preview=1`)).json();
    const block = stored.blocks.find((b: { type: string }) => b.type === "video");
    expect(block.start).toBe(12);
    expect(block.duration).toBe(272);
    expect(block.moments).toEqual([
      { label: "The chain begins", seconds: 77 },
      { label: "Questions", seconds: 201 },
    ]);
    expect(block.transcript_anchor).toBe("transcript");
    await page.goto(`/workbench/${EDIT_SLUG}/content`);
    await expect(page.locator(".tlr-video-preview .tlr-video-moment")).toHaveCount(2);
  });
});
