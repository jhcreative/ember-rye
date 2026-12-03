import { expect, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";

// A REAL two-finger pinch (BACKLOG-0521). Playwright's `page.touchscreen` taps with one finger
// only, and a mouse never reaches two pointers, which is why a desktop simulator "showed no
// change" (gallery-enhance, 2026-09-02). Chromium's CDP `Input.dispatchTouchEvent` sends real
// multi-point touches, which the page receives as two PointerEvents, the same path a phone takes.
// Chromium only: the spec that calls this skips elsewhere. A phone still closes the story.

/** A phone-shaped context: touch on, mobile viewport, so `touch-action` is honoured. */
export async function phoneContext(browser: Browser, baseURL: string | undefined, width = 390): Promise<BrowserContext> {
  return browser.newContext({
    baseURL,
    viewport: { width, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 2,
  });
}

/** Spread two fingers about the target's centre from ±20px to ±(20 + 8·steps)px, then lift. */
export async function pinchOut(page: Page, target: Locator, steps = 10): Promise<void> {
  const box = await target.boundingBox();
  expect(box, "the pinch target has no box").not.toBeNull();
  const cx = box!.x + box!.width / 2;
  const cy = box!.y + box!.height / 2;
  const cdp = await page.context().newCDPSession(page);
  const at = (d: number) => [
    { x: cx - d, y: cy, id: 0 },
    { x: cx + d, y: cy, id: 1 },
  ];
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(20) });
  // A frame apart, as fingers move. Sent back to back, Chromium never reads them as a gesture,
  // so the page's own zoom could not happen and `pageScale` would hold at 1 for nothing.
  for (let k = 1; k <= steps; k++) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(20 + k * 8) });
    await page.waitForTimeout(16);
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

/** The image's scale from its computed transform (1 when there is none). */
export async function imageScale(img: Locator): Promise<number> {
  return img.evaluate((el) => {
    const t = getComputedStyle(el).transform;
    return t === "none" ? 1 : new DOMMatrixReadOnly(t).a;
  });
}

/** The page's own pinch zoom: 1 unless the browser zoomed the whole page. */
export async function pageScale(page: Page): Promise<number> {
  return page.evaluate(() => window.visualViewport?.scale ?? 1);
}
