/**
 * BACKLOG-0434 — one tile grid, one item panel, drag to reorder.
 *
 * The image gallery is the first consumer of MediaTileGrid and ItemPanel, and the one this spec
 * drives: a site gallery of three images, opened under Content → Galleries.
 *
 *   AC-3 mouse  — at 1440×900 the third tile drags to the front; the stored order follows, and the
 *                 live region says where it went
 *   AC-3 touch  — at 390×844 with a touch screen, a finger rests on the first tile, then carries it
 *                 to the end; the stored order follows. A finger that moves at once is a scroll and
 *                 reorders nothing
 *   AC-2 panel  — the item panel's pinned row moves the open image (Move down, Move to top) and
 *                 says the new place; the fields are the panel's full width
 *   axe         — the grid and the open panel have no serious WCAG 2.1 AA violation
 *
 * The truth is read back from /api/site-settings, where the registry is stored; what the grid shows
 * proves nothing (the gallery-save-on-leave pattern). Hermetic (PQ-7): its own gallery and uploads.
 *
 * HOW A TOUCH IS MADE. Playwright has `touchscreen.tap` and no drag, so the touch test drives
 * Chromium's input domain (`Input.dispatchTouchEvent`) in a touch context: real touch input, from
 * which the browser makes the pointer events the grid listens to, hold timer and all.
 */
import { expect, test, type APIRequestContext, type Browser, type Locator, type Page } from "@playwright/test";

import { expectNoSeriousA11yViolations } from "./axe";
import { settle } from "./workbench-walk";

const GALLERY = "e2e-tile-drag";
const TITLE = "Tile Drag";
const ALTS = ["first", "second", "third"];

const PNG_2X2 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGM8UaHBwMDAxAAGABGqAWwlOJ85AAAAAElFTkSuQmCC",
  "base64",
);

async function provision(request: APIRequestContext): Promise<void> {
  const items = [];
  for (const alt of ALTS) {
    const up = await request.post("/api/media", {
      multipart: {
        file: { name: `e2e-tile-drag-${alt}.png`, mimeType: "image/png", buffer: PNG_2X2 },
        name: `e2e-tile-drag-${alt}-${Date.now()}.png`,
      },
    });
    expect(up.status(), `media upload failed: ${await up.text()}`).toBe(201);
    items.push({ media_id: (await up.json()).id as string, alt });
  }
  const current = await (await request.get("/api/site-settings")).json();
  const others = (current.galleries ?? []).filter((g: { name?: string }) => g?.name !== GALLERY);
  const put = await request.put("/api/site-settings", {
    data: { galleries: [...others, { name: GALLERY, title: TITLE, layout: "grid", items }] },
  });
  expect(put.ok(), `gallery bind failed: ${await put.text()}`).toBeTruthy();
}

async function storedAlts(request: APIRequestContext): Promise<string[]> {
  const s = await (await request.get("/api/site-settings")).json();
  const g = (s.galleries ?? []).find((x: { name?: string }) => x.name === GALLERY);
  return (g?.items ?? []).map((it: { alt: string }) => it.alt);
}

async function openGallery(page: Page): Promise<Locator> {
  await settle(page, "/workbench/content/galleries");
  await page.getByRole("button", { name: TITLE, exact: true }).click();
  const grid = page.getByRole("list", { name: `Images in ${TITLE}` });
  await expect(grid.getByRole("button", { name: /^Edit image: / })).toHaveCount(3);
  return grid;
}

const tile = (grid: Locator, alt: string) => grid.getByRole("button", { name: `Edit image: ${alt}`, exact: true });

async function centre(l: Locator) {
  const b = (await l.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

test.describe("BACKLOG-0434 — drag to reorder, one item panel", () => {
  test.beforeEach(async ({ request }) => {
    test.setTimeout(90_000);
    await provision(request);
  });

  test("AC-3 mouse at 1440: the third tile drags to the front; storage and the live region follow", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const grid = await openGallery(page);
    await expectNoSeriousA11yViolations(page, '[aria-label="Images in Tile Drag"]');

    const from = await centre(tile(grid, "third"));
    const to = await centre(tile(grid, "first"));
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    // A real hand: several steps, so the 5px threshold is crossed and the slots are followed.
    await page.mouse.move(from.x - 10, from.y, { steps: 3 });
    await page.mouse.move(to.x - 20, to.y, { steps: 12 });
    // Mid-drag, one tile is in hand and the others have made room for it.
    await expect(grid.locator("li[data-dragging]")).toHaveCount(1);
    await page.mouse.up();

    await expect(grid.locator("li[data-dragging]")).toHaveCount(0);
    await expect(page.getByRole("status").filter({ hasText: "Moved third to position 1 of 3." })).toHaveCount(1);
    // A drop is not a click: no panel opened.
    await expect(page.getByRole("dialog", { name: "Gallery image" })).toBeHidden();
    await expect
      .poll(() => storedAlts(page.request), { message: "the new order is stored", timeout: 8_000 })
      .toEqual(["third", "first", "second"]);
  });

  test("AC-3: Escape mid-drag puts the tile back and stores nothing", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const grid = await openGallery(page);
    const from = await centre(tile(grid, "third"));
    const to = await centre(tile(grid, "first"));
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 10 });
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(grid.locator("li[data-dragging]")).toHaveCount(0);
    await expect(page.getByRole("status").filter({ hasText: "Move cancelled." })).toHaveCount(1);
    await page.waitForTimeout(1_500); // past the registry's 900ms debounce
    expect(await storedAlts(page.request)).toEqual(ALTS);
  });

  test("AC-2 at 1440: the panel's pinned row moves the open image and says where; fields are full width", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const grid = await openGallery(page);
    await tile(grid, "first").click();
    const panel = page.getByRole("dialog", { name: "Gallery image" });
    await expect(panel).toBeVisible();

    await panel.getByRole("button", { name: "Move down" }).click();
    await expect(panel.getByRole("status")).toHaveText("Position 2 of 3.");
    await expect(panel.getByRole("button", { name: "Move to top" })).toBeEnabled();
    await panel.getByRole("button", { name: "Move to top" }).click();
    await expect(panel.getByRole("status")).toHaveText("Position 1 of 3.");
    await expect(panel.getByRole("button", { name: "Move up" })).toBeDisabled();
    // At the top the control is unavailable (aria-disabled) but keeps the focus it held, so a
    // keyboard author is not dropped to the page (v1.1.1 review M-2).
    await expect(panel.getByRole("button", { name: "Move to top" })).toBeDisabled();
    await expect(panel.getByRole("button", { name: "Move to top" })).toBeFocused();
    // From the keyboard: Move down to the end, then Enter again is a no-op that keeps the focus.
    const down = panel.getByRole("button", { name: "Move down" });
    await down.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await expect(panel.getByRole("status")).toHaveText("Position 3 of 3.");
    await expect(down).toBeDisabled();
    await expect(down).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(panel.getByRole("status")).toHaveText("Position 3 of 3.");
    await panel.getByRole("button", { name: "Move to top" }).click();

    // The alt field is the panel's width less its gutters, not TextInput's lone-field 300px.
    const alt = panel.getByLabel("Alt — describe the image (≠ caption)");
    const w = (await alt.boundingBox())!.width;
    expect(w, "the alt field spans the panel").toBeGreaterThan(360);
    await expectNoSeriousA11yViolations(page, "dialog[open]");

    await panel.getByRole("button", { name: "Move down" }).click();
    await page.keyboard.press("Escape");
    await expect
      .poll(() => storedAlts(page.request), { message: "the moves are stored", timeout: 8_000 })
      .toEqual(["second", "first", "third"]);
  });

  test("AC-3 touch at 390: a resting finger carries the first tile to the end; a moving one scrolls", async ({
    browser,
  }) => {
    const { page, close } = await touchPage(browser);
    try {
      const grid = await openGallery(page);
      const cdp = await page.context().newCDPSession(page);
      const touch = (type: "touchStart" | "touchMove" | "touchEnd", p?: { x: number; y: number }) =>
        cdp.send("Input.dispatchTouchEvent", {
          type,
          touchPoints: p ? [{ x: Math.round(p.x), y: Math.round(p.y) }] : [],
        });

      // At 390 the grid opens below the fold, and a touch is made at viewport coordinates: a tile
      // out of view is never touched at all (Tier 3, 2026-10-17). Bring it in first.
      await grid.scrollIntoViewIfNeeded();
      // A finger that moves at once is the page's: nothing reorders, nothing opens.
      let from = await centre(tile(grid, "first"));
      await touch("touchStart", from);
      for (let i = 1; i <= 6; i++) await touch("touchMove", { x: from.x, y: from.y - i * 12 });
      await page.waitForTimeout(250); // lift at rest: no fling carries on after the finger
      await touch("touchEnd");
      await expect(grid.locator("li[data-dragging]")).toHaveCount(0);

      // A touch that lands while a fling is still scrolling arrives uncancelable (it stops the
      // fling; Chromium then cancels its pointer), which is the platform's, not the grid's (Tier 3,
      // 2026-10-17). That finger lifted at rest; let the page's scroll come to rest too.
      let last = NaN;
      await expect
        .poll(
          async () => {
            const y = await page.evaluate(() => window.scrollY);
            const still = y === last;
            last = y;
            return still;
          },
          { message: "the page has stopped scrolling", intervals: [200] },
        )
        .toBe(true);
      // A finger that rests, then moves, carries the tile. (The scroll above may have moved it.)
      await grid.scrollIntoViewIfNeeded();
      from = await centre(tile(grid, "first"));
      const to = await centre(tile(grid, "third"));
      await touch("touchStart", from);
      await page.waitForTimeout(450); // past the 300ms hold
      for (let i = 1; i <= 10; i++) {
        await touch("touchMove", { x: from.x + ((to.x + 30 - from.x) * i) / 10, y: from.y + ((to.y - from.y) * i) / 10 });
      }
      await expect(grid.locator("li[data-dragging]")).toHaveCount(1);
      await touch("touchEnd", undefined);
      await expect(grid.locator("li[data-dragging]")).toHaveCount(0);
      await expect(page.getByRole("dialog", { name: "Gallery image" })).toBeHidden();
      await expect
        .poll(() => storedAlts(page.request), { message: "the touch order is stored", timeout: 8_000 })
        .toEqual(["second", "third", "first"]);
      await expectNoSeriousA11yViolations(page, '[aria-label="Images in Tile Drag"]');
    } finally {
      await close();
    }
  });
});

/** A signed-in phone: 390×844, a touch screen, the admin session. */
async function touchPage(browser: Browser): Promise<{ page: Page; close: () => Promise<void> }> {
  const context = await browser.newContext({
    storageState: "e2e/.auth/admin.json",
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  return { page, close: () => context.close() };
}
