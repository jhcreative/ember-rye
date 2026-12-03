/**
 * THE VIDEO GALLERY ON A PHONE (BACKLOG-0393). The checks a phone can answer — the facade at rest,
 * the rail, the frame sizes at 390 × 844, the lightbox (a modal dialog holding a cross-origin
 * player), the form and axe — run on the phone projects (`webkit-mobile`: iPhone 14, WebKit;
 * `chromium-mobile`: Pixel 7) and, like every spec, on `chromium` at the same 390 width. The desktop
 * rows (keyboard reach, no JS, the editor, the caps, the screens) are video-gallery.spec.ts's.
 *
 * The harness and the checks are video-gallery-shared.ts; a phone context inherits the project's
 * touch and mobile settings there.
 */
import { test } from "@playwright/test";

import {
  PHONE,
  TALL,
  TALL_BARE,
  TALL_COVERED,
  WIDE,
  WIDE_BARE,
  WIDE_COVERED,
  WIDE_GRID,
  TALL_GRID,
  checkAspect,
  checkGrid,
  checkAxe,
  checkCloseAndNext,
  checkForm,
  checkLightbox,
  checkRail,
  checkRest,
  seedGalleryPages,
  visitor,
} from "./video-gallery-shared";

test.beforeAll(async ({ request }) => {
  test.setTimeout(120_000);
  await seedGalleryPages(request);
});

test.describe("on a phone — AC-1, AC-2, AC-3", () => {
  for (const [slug, expectThird] of [
    [WIDE_COVERED, "none"],
    [TALL_BARE, "none"],
    [WIDE_BARE, "posters"],
  ] as const) {
    test(`AC-1 ${slug}: no iframe; third-party requests: ${expectThird}`, async ({ browser }) => {
      const v = await visitor(browser, PHONE);
      await checkRest(v, slug, expectThird);
      await v.close();
    });
  }

  test("AC-2: arrows hidden at the ends, a press moves one whole frame", async ({ browser }) => {
    const v = await visitor(browser, PHONE);
    await checkRail(v);
    await v.close();
  });

  for (const [slug, aspect] of [
    [WIDE_COVERED, "16:9"],
    [WIDE_BARE, "16:9"],
    [TALL_COVERED, "9:16"],
    [TALL_BARE, "9:16"],
  ] as const) {
    test(`AC-3 ${slug}: every frame ${aspect} within 1px, at its cap or the column`, async ({ browser }) => {
      const v = await visitor(browser, PHONE);
      await checkAspect(v, slug, aspect, PHONE.height);
      await v.close();
    });
  }
});

test.describe("on a phone — BACKLOG-0433 grid", () => {
  for (const [slug, aspect, cols] of [
    [WIDE_GRID, "16:9", 1],
    [TALL_GRID, "9:16", 2],
  ] as const) {
    test(`${aspect}: ${cols} across, no rail, every film opens the lightbox`, async ({ browser }) => {
      const v = await visitor(browser, PHONE);
      await checkGrid(v, slug, aspect, cols);
      await v.close();
    });
  }
});

test.describe("on a phone — AC-5 lightbox, AC-8 form", () => {
  for (const [slug, set, aspect] of [
    [WIDE_COVERED, WIDE, "16:9"],
    [TALL_COVERED, TALL, "9:16"],
  ] as const) {
    test(`AC-5 ${aspect}: plays enlarged; Escape stops it and returns focus`, async ({ browser }) => {
      const v = await visitor(browser, PHONE);
      // Mobile WebKit has no wheel to drive; the modal covers the viewport, so the lock is the proof.
      await checkLightbox(v, slug, set, aspect, "lock");
      await v.close();
    });
  }

  test("AC-5: ✕ closes the same way, and the next film replaces the last — never two", async ({ browser }) => {
    const v = await visitor(browser, PHONE);
    await checkCloseAndNext(v);
    await v.close();
  });

  test("AC-8: the player's form, the 9:16 fallback titled", async ({ browser }) => {
    const v = await visitor(browser, PHONE);
    await checkForm(v);
    await v.close();
  });

  for (const slug of [WIDE_COVERED, TALL_BARE]) {
    test(`AC-8 ${slug}: no serious axe violations at rest and with the lightbox open`, async ({ browser }) => {
      const v = await visitor(browser, PHONE);
      await checkAxe(v, slug);
      await v.close();
    });
  }
});
