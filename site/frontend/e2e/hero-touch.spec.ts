import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { expectOk } from "./expect-response";
import { isMobileProject } from "./mobile-projects";

/**
 * BACKLOG-0141 — the hero settle under a FINGER.
 *
 * Until this file, every Playwright project was `Desktop Chrome` and no spec had ever
 * produced a touch event on any engine, so `onTouchMove` — the handler that froze real
 * iPhones — had never run under test. Two things are asserted here, on two projects:
 *
 *   • `chromium` (fine pointer): the arrival gate is still there, and the 0141 sequence —
 *     dock, swipe up, swipe DOWN — lets every gesture through after the arrival. On the code
 *     0141 replaced, the third gesture was refused, and so was every one after it. Since
 *     BACKLOG-0475 there is no floor: the up swipe passes too, and any input climbs to the top.
 *   • the phone projects (`webkit-mobile` = iPhone 14, `chromium-mobile` = Pixel 7): the gate is GONE. No
 *     touchmove is ever prevented, in any direction, at any position; reload from depth and
 *     back-navigation both come back scrollable; docked and `--hero-p` always agree.
 *
 * HOW A GESTURE IS PRODUCED. Playwright has `touchscreen.tap` and no swipe, so each gesture
 * is a constructed `touchstart` + `touchmove` pair dispatched on `window` — the same target
 * the enhancer listens on — with a real `Touch` carrying `clientY`. `dispatchEvent` returns
 * `false` when a listener called `preventDefault()`, which is exactly the fact under test:
 * "was this swipe refused". The page does not actually scroll from a synthetic touch (no
 * browser scrolls on script-made events), so position is set with `scrollTo` between
 * gestures, which is also what the old inference could not see — a prevented gesture and a
 * position set from outside look identical to it, and that is the deadlock.
 *
 * Own page, `nav_area: "private"`, the hero-text.spec.ts pattern (PQ-7).
 */

const SLUG = "e2e-hero-touch";
const OTHER_SLUG = "e2e-hero-touch-away";
const TEXT_SLUG = "e2e-hero-touch-text";

const inputMode = (page: Page) =>
  page.evaluate(
    () => document.querySelector<HTMLElement>(".tlr-hero")?.dataset.heroInput,
  );

const heroProgress = (page: Page) =>
  page.evaluate(() =>
    Number(
      getComputedStyle(document.querySelector(".tlr-hero")!).getPropertyValue(
        "--hero-p",
      ),
    ),
  );

const isDocked = (page: Page) =>
  page.evaluate(() =>
    document.querySelector(".tlr-hero")!.hasAttribute("data-hero-docked"),
  );

/** The settle distance the enhancer itself measures: the spacer's rendered height. */
const settleDistance = (page: Page) =>
  page.evaluate(
    () =>
      document.querySelector(".tlr-hero__spacer")!.getBoundingClientRect()
        .height,
  );

/**
 * One touch gesture: finger lands at `fromY`, moves to `toY`. Resolves to whether the MOVE
 * was allowed (`true`) or refused by a `preventDefault()` (`false`).
 */
async function swipe(page: Page, fromY: number, toY: number): Promise<boolean> {
  return page.evaluate(
    ([a, b]) => {
      // Chromium constructs `Touch`; WebKit calls that an illegal constructor and offers the
      // legacy `document.createTouch` / `createTouchList` instead. Both produce a real
      // `Touch` with a `clientY` the enhancer reads — the same event, two spellings.
      type LegacyDoc = Document & {
        createTouch?: (
          view: Window,
          target: EventTarget,
          id: number,
          pageX: number,
          pageY: number,
          screenX: number,
          screenY: number,
        ) => Touch;
        createTouchList?: (...touches: Touch[]) => TouchList;
      };
      const doc = document as LegacyDoc;
      const touch = (y: number): Touch => {
        try {
          return new Touch({
            identifier: 1,
            target: document.body,
            clientX: 180,
            clientY: y,
          });
        } catch {
          return doc.createTouch!(window, document.body, 1, 180, y, 180, y);
        }
      };
      const ev = (type: string, y: number) => {
        const t = touch(y);
        // WebKit's init dictionary wants its own `TouchList` where the spec (and the TS lib)
        // say `sequence<Touch>`; the cast is the two disagreeing, not a lie about the value.
        const touches = (doc.createTouchList
          ? doc.createTouchList(t)
          : [t]) as unknown as Touch[];
        return new TouchEvent(type, {
          cancelable: true,
          bubbles: true,
          touches,
        });
      };
      window.dispatchEvent(ev("touchstart", a));
      return window.dispatchEvent(ev("touchmove", b));
    },
    [fromY, toY],
  );
}

/** Finger moves UP the screen → the page would scroll DOWN. */
const swipeToScrollDown = (page: Page) => swipe(page, 600, 450);
/** Finger moves DOWN the screen → the page would scroll UP. */
const swipeToScrollUp = (page: Page) => swipe(page, 450, 600);

async function putPage(
  request: APIRequestContext,
  slug: string,
  title: string,
  mediaId: string,
  hero: Record<string, unknown> = {
    hero_layout: "image_hero",
    hero_media_id: mediaId,
  },
) {
  const existing = await request.get(`/api/pages/${slug}?preview=1`);
  const body = {
    title,
    html: "",
    js: "",
    scss: "",
    content_mode: "blocks",
    blocks: Array.from({ length: 30 }, (_, i) => ({
      type: "section",
      headline: { type: "h2", inlines: [{ text: `Section ${i + 1}` }] },
      content: [
        {
          type: "p",
          inlines: [
            { text: "Body content under the arrival, tall enough to scroll." },
          ],
        },
      ],
    })),
    nav_area: "private",
    status: "published",
    ...hero,
  };
  if (!existing.ok()) {
    const created = await request.post("/api/pages", {
      data: { slug, ...body },
    });
    expect(
      created.ok(),
      `could not create ${slug}: ${created.status()} ${await created.text()}`,
    ).toBe(true);
  }
  const res = await request.put(`/api/pages/${slug}`, { data: body });
  expect(
    res.ok(),
    `could not provision ${slug}: ${res.status()} ${await res.text()}`,
  ).toBe(true);
  const check = await request.get(`/api/pages/${slug}`);
  await expectOk(check, `${slug} is not publicly readable after provisioning`);
  expect((await check.json()).status, `${slug} did not publish`).toBe(
    "published",
  );
}

test.beforeAll(async ({ playwright, baseURL }) => {
  const request = await playwright.request.newContext({
    baseURL,
    storageState: "e2e/.auth/admin.json",
  });
  const media = await request.get("/api/media?limit=1");
  await expectOk(media, "media library unreadable");
  const mediaBody = await media.json();
  const items = Array.isArray(mediaBody) ? mediaBody : (mediaBody.items ?? []);
  expect(
    items.length,
    "no seeded library image to build an image hero from",
  ).toBeGreaterThan(0);
  await putPage(request, SLUG, "Touch Hero", items[0].id);
  await putPage(request, OTHER_SLUG, "Touch Hero Away", items[0].id);
  // A TEXT hero too: v0.9.73 moved `docked` to the midpoint and the Text Hero's composition
  // (hidden on docked) vanished mid-pull. Nothing here had looked at a Text Hero.
  await putPage(request, TEXT_SLUG, "Touch Text Hero", items[0].id, {
    hero_layout: "text_hero",
    hero_text: {
      eyebrow: "From the founder",
      headline: "Every site we build is made to be handed over.",
      body: "First paragraph.",
      cta: { type: "cta", label: "See the menu", href: "/menu" },
      code: { type: "code", html: "", js: "", scss: "" },
    },
  });
  await request.dispose();
});

test.describe("fine pointer — the gate stays on the way down, and nothing is refused on the way back", () => {
  test.skip(
    () => isMobileProject(test.info().project.name),
    "the gate is fine-pointer only; the coarse contract is the describe below",
  );

  test("AC-01: after the arrival, no gesture is refused in either direction", async ({
    page,
  }) => {
    await page.goto(`/${SLUG}`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => inputMode(page)).toBe("fine");
    const distance = await settleDistance(page);

    // 1. The arrival: the first downward gesture is killed and replaced by the glide.
    expect(
      await swipeToScrollDown(page),
      "the first downward swipe is the gate's to refuse",
    ).toBe(false);
    await expect
      .poll(() => heroProgress(page), { timeout: 5_000 })
      .toBeGreaterThan(0.99);
    expect(await isDocked(page)).toBe(true);
    // The fixed lock window, plus a margin — nothing below may be attributed to it.
    await page.waitForTimeout(1_800);

    // 2. Just below the content top: an upward swipe passes (BACKLOG-0475, the floor is gone).
    await page.evaluate((y) => window.scrollTo(0, y), distance + 100);
    await expect
      .poll(() => page.evaluate(() => window.scrollY))
      .toBe(distance + 100);
    expect(await swipeToScrollUp(page), "an upward swipe passes").toBe(true);

    // 3. THE 0141 STEP. Same position, a DOWNWARD swipe, and the one after it.
    expect(await swipeToScrollDown(page), "a downward swipe passes").toBe(true);
    expect(await swipeToScrollDown(page), "and the one after that").toBe(true);
  });

  // BACKLOG-0475 (John, 2026-10-29, on his trackpad). Every input climbs back to y = 0 with the
  // hero whole, and the gate re-arms. Red on v1.1.4: each one stopped at `distance`.
  const dock = async (page: Page, slug = SLUG) => {
    await page.goto(`/${slug}`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => inputMode(page)).toBe("fine");
    const distance = await settleDistance(page);
    await page.mouse.move(400, 300);
    await page.mouse.wheel(0, 120);
    await expect
      .poll(() => heroProgress(page), { timeout: 5_000 })
      .toBeGreaterThan(0.99);
    await page.waitForTimeout(1_800);
    await page.evaluate((y) => window.scrollTo(0, y), distance + 400);
    await page.waitForTimeout(300);
    return distance;
  };
  const expectHeroWhole = async (page: Page) => {
    await expect
      .poll(() => page.evaluate(() => window.scrollY), { timeout: 5_000 })
      .toBe(0);
    await expect.poll(() => heroProgress(page)).toBe(0);
    await expect.poll(() => isDocked(page)).toBe(false);
  };

  for (const [name, climb] of [
    ["the wheel", async (page: Page) => {
      for (let i = 0; i < 16; i++) {
        await page.mouse.wheel(0, -240);
        await page.waitForTimeout(60);
      }
    }],
    ["the Home key", (page: Page) => page.keyboard.press("Home")],
    ["Page Up", async (page: Page) => {
      for (let i = 0; i < 5; i++) {
        await page.keyboard.press("PageUp");
        await page.waitForTimeout(250);
      }
    }],
    ["scrollTo(0, 0)", (page: Page) =>
      page.evaluate(() => window.scrollTo(0, 0))],
  ] as const) {
    test(`0475: ${name} returns to the top with the hero whole`, async ({ page }) => {
      await dock(page);
      await climb(page);
      await expectHeroWhole(page);
      // The climb's tail must not read as a scroll down (found on the first run: the engine
      // settled 0, 6, 0 and the re-armed gate threw the page back to the dock line).
      await page.waitForTimeout(900);
      expect(await page.evaluate(() => window.scrollY), "the page stayed at the top").toBe(0);
    });
  }

  test("0475: a stop in the in-between finishes on the way up", async ({ page }) => {
    const distance = await dock(page);
    await page.evaluate((y) => window.scrollTo(0, y), Math.ceil(distance * 0.6));
    await expectHeroWhole(page);
  });

  test("0475: a stop in the in-between finishes on the way down", async ({ page }) => {
    const distance = await dock(page);
    await page.evaluate((y) => window.scrollTo(0, y), Math.ceil(distance * 0.3));
    await expect.poll(() => isDocked(page)).toBe(false);
    await page.evaluate((y) => window.scrollTo(0, y), Math.ceil(distance * 0.6));
    await expect
      .poll(() => page.evaluate(() => window.scrollY), { timeout: 5_000 })
      .toBeGreaterThanOrEqual(Math.floor(distance));
    await expect.poll(() => isDocked(page)).toBe(true);
  });

  test("0475: the Text Hero climbs back whole too", async ({ page }) => {
    await dock(page, TEXT_SLUG);
    await page.keyboard.press("Home");
    await expectHeroWhole(page);
  });

  test("0475: a position that lands after mount is honoured, not thrown away (HERO-03)", async ({
    page,
  }) => {
    // A late restore, as WebKit does: Back mounts the page at y = 0, honoured, then the position
    // comes. The hold is 500ms, so this lands after it.
    await page.goto(`/${SLUG}`);
    await page.goto(`/${TEXT_SLUG}`);
    await page.goBack();
    await page.waitForTimeout(700);
    await page.evaluate(() => window.scrollTo(0, 1200));
    await page.waitForTimeout(700);
    expect(await page.evaluate(() => window.scrollY), "the reader stays where they landed").toBe(1200);
  });

  test("0475: Back to a page left at the top shows the hero whole (HERO-03)", async ({ page }) => {
    await page.goto(`/${SLUG}`);
    await page.goto(`/${TEXT_SLUG}`);
    await page.goBack();
    await page.waitForTimeout(1_400);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await expect.poll(() => isDocked(page)).toBe(false);
    await expect.poll(() => heroProgress(page)).toBe(0);
  });

  test("0475: at the top the gate re-arms, so the next gesture is an arrival", async ({
    page,
  }) => {
    await dock(page);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expectHeroWhole(page);
    expect(await swipeToScrollDown(page), "the gate refuses it").toBe(false);
    await expect
      .poll(() => heroProgress(page), { timeout: 5_000 })
      .toBeGreaterThan(0.99);
    await expect.poll(() => isDocked(page)).toBe(true);
  });
});

const scrollY = (page: Page) => page.evaluate(() => window.scrollY);

/** Every `[hero] wheel` line the page logs under `?hero-trace`. */
function heroTrace(page: Page): string[] {
  const lines: string[] = [];
  page.on("console", (m) => {
    if (m.text().startsWith("[hero] wheel")) lines.push(m.text());
  });
  return lines;
}

/** A trackpad flick from the hero: a dense, decaying wheel stream (macOS momentum's shape),
 *  carried on until the arrival's glide has landed, so the tail is live at the landing. */
async function flickUntilLanded(page: Page, distance: number): Promise<void> {
  for (let i = 0; i < 80; i++) {
    await page.mouse.wheel(0, Math.max(4, Math.round(40 * Math.exp(-i / 8))));
    await page.waitForTimeout(40);
    if (Math.abs((await scrollY(page)) - distance) <= 1) return;
  }
  throw new Error("the flick never landed on the content top");
}

test.describe("fine pointer — the arrival absorbs the tail of its own gesture, and no more", () => {
  // A height whose 1.2× is FRACTIONAL (761 → 913.2): the glide lands on an integer against
  // it, which is the shape John's window has and the shape that let the tail through when a
  // `< distance` test called every landing "short" (trace, 2026-09-14). At 900 the spacer is
  // exactly 1080 and none of this is reachable.
  test.use({ viewport: { width: 1280, height: 761 } });
  test.skip(
    () => isMobileProject(test.info().project.name),
    "wheel gestures — mobile WebKit has no wheel and the coarse path has no lock",
  );

  // THE TAIL IS ABSORBED, FOR AT MOST THE CAP (2026-10-07). These two replaced "a decaying
  // flick … STAYS" (2.4s of tail) and "a long-tailed flick" (3.4s): since the absorb cap the
  // arrival owns 400ms of wheel after the landing, not a whole tail. Inside it the tail is
  // killed, never corrected (John, 09-14: content scrolling out and bouncing back is "kind of
  // janky"); after it the page is the reader's whatever arrives, and nothing pulls it back.
  test("the tail of the landing flick is absorbed: lands on the content top and STAYS (no overshoot)", async ({
    page,
  }) => {
    await page.goto(`/${SLUG}`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => inputMode(page)).toBe("fine");
    const distance = await settleDistance(page);
    await page.mouse.move(200, 400);
    await flickUntilLanded(page, distance);
    // …and its tail carries on, decaying, for another ~250ms.
    let maxY = 0;
    for (const delta of [9, 8, 7, 6, 5]) {
      await page.mouse.wheel(0, delta);
      await page.waitForTimeout(40);
      maxY = Math.max(maxY, await scrollY(page));
    }
    expect(maxY - distance, "the tail leaked past the content top").toBeLessThanOrEqual(1);
    await page.waitForTimeout(800);
    await expect.poll(() => page.evaluate((d) => Math.abs(window.scrollY - d), distance)).toBeLessThanOrEqual(1);
    expect(await heroProgress(page)).toBe(1);
  });

  test("after the cap, any wheel input scrolls, whatever its cadence, and nothing pulls it back", async ({
    page,
  }) => {
    const trace = heroTrace(page);
    await page.goto(`/${SLUG}?hero-trace`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => inputMode(page)).toBe("fine");
    const distance = await settleDistance(page);
    await page.mouse.move(200, 400);
    await flickUntilLanded(page, distance);
    const t = Date.now();
    // A stream no rule can call a hand: level, never climbing, never at the flick's peak.
    let movedAt: number | null = null;
    while (Date.now() - t < 1_200) {
      await page.mouse.wheel(0, 6);
      await page.waitForTimeout(60);
      if (movedAt === null && (await scrollY(page)) > distance + 3) movedAt = Date.now() - t;
    }
    // console: the measurement, read in the run log
    console.log(`[cap] a level tail scrolled ${movedAt}ms after the landing`);
    expect(movedAt, "the page was still held 1.2s after the landing").not.toBeNull();
    expect(movedAt!, "held past the absorb cap (400ms) plus a step").toBeLessThan(650);
    // Released by the cap's clock, not by a misread shape: no rule fired, and the next wheel
    // line after the refused tail reads `open`.
    expect(trace.filter((l) => l.includes("RELEASE(")), "a rule released a level tail").toEqual([]);
    const lastRefused = trace.map((l) => l.includes("refused")).lastIndexOf(true);
    expect(trace[lastRefused + 1], "what came after the tail").toMatch(/ open y=\d+ landing\+\d+ms/);
    const moved = (await scrollY(page)) - distance;
    await page.waitForTimeout(800);
    expect((await scrollY(page)) - distance, "the reader's scroll was pulled back").toBeGreaterThanOrEqual(moved - 1);
  });

  // THE KEYBOARD (John, 2026-10-07: "the arrow down click needs three clicks to release the page
  // scroll — not good for keyboard users"). Keys have no momentum, so nothing of theirs is ever
  // absorbed: the FIRST press after the landing scrolls, mid-tail too, and stays scrolled.
  //
  // KEY_AFTER_SMOOTH_MS: WebKit itself drops an arrow key pressed within ~100ms of ANY smooth
  // scroll's end (measured on desktop WebKit with a plain `scrollTo({behavior: "smooth"})`, the
  // hero's lock long gone: ArrowDown moved 0px at 0 and 100ms, 40px at 200ms). 250ms is past
  // that and still well inside the 400ms absorb cap, so the press lands while the lock holds.
  const KEY_AFTER_SMOOTH_MS = 250;
  for (const key of ["ArrowDown", "PageDown", "Space"] as const) {
    test(`after a flick lands, ONE ${key} scrolls the page while the wheel's tail is still arriving`, async ({
      page,
    }) => {
      await page.goto(`/${SLUG}`);
      await page.evaluate(() => window.scrollTo(0, 0));
      await expect.poll(() => inputMode(page)).toBe("fine");
      const distance = await settleDistance(page);
      await page.mouse.move(200, 400);
      await flickUntilLanded(page, distance);
      await page.mouse.wheel(0, 9); // the tail, still arriving
      await page.waitForTimeout(KEY_AFTER_SMOOTH_MS);
      await page.keyboard.press(key);
      await expect.poll(() => page.evaluate((d) => window.scrollY - d, distance), { timeout: 1_000 }).toBeGreaterThan(20);
      await page.mouse.wheel(0, 8); // more tail: absorbed, and the key's scroll is not undone
      await page.waitForTimeout(800);
      expect((await scrollY(page)) - distance, `the ${key} scroll was pulled back`).toBeGreaterThan(20);
    });
  }

  test("after the hero BUTTON lands, ONE ArrowDown scrolls the page and it stays (not three)", async ({ page }) => {
    await page.goto(`/${SLUG}`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => inputMode(page)).toBe("fine");
    const distance = await settleDistance(page);
    await page.locator(".tlr-hero__scrollcue").click();
    await expect.poll(() => page.evaluate((d) => Math.abs(window.scrollY - d), distance)).toBeLessThanOrEqual(1);
    await page.waitForTimeout(KEY_AFTER_SMOOTH_MS);
    await page.keyboard.press("ArrowDown");
    await expect.poll(() => page.evaluate((d) => window.scrollY - d, distance), { timeout: 1_000 }).toBeGreaterThan(20);
    await page.waitForTimeout(800);
    expect((await scrollY(page)) - distance, "the tail catch pulled the press back").toBeGreaterThan(20);
  });

  // THE TRACKPAD (John, 2026-10-07: "trackpad … still keep user from scrolling main content after
  // arriving from hero"). A new gesture RAMPS — 1.3–1.6× an event — and the 2×-in-one-event rule
  // never saw it; only the 4s ceiling let it through.
  test("after a flick lands, a NEW trackpad gesture after a short gap scrolls at once", async ({ page }) => {
    const trace = heroTrace(page);
    await page.goto(`/${SLUG}?hero-trace`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => inputMode(page)).toBe("fine");
    const distance = await settleDistance(page);
    await page.mouse.move(200, 400);
    await flickUntilLanded(page, distance);
    await page.waitForTimeout(60); // fingers down again: the momentum stops
    const t = Date.now();
    let movedAt: number | null = null;
    for (const delta of [2, 3, 5, 8, 12, 16, 20, 24]) {
      await page.mouse.wheel(0, delta);
      await page.waitForTimeout(16);
      if (movedAt === null && (await scrollY(page)) > distance + 3) movedAt = Date.now() - t;
    }
    // console: the measurement, read in the run log
    console.log(`[new hand] the ramp scrolled ${movedAt}ms after it began`);
    expect(movedAt, "the new gesture never moved the page").not.toBeNull();
    expect(movedAt!, "the new gesture was held").toBeLessThan(250);
    expect(trace.find((l) => l.includes("RELEASE(")), "released by its shape, not the cap").toContain("RELEASE(climb)");
  });

  test("a new hand releases the lock at once: a larger delta after a dying tail scrolls immediately", async ({
    page,
  }) => {
    await page.goto(`/${SLUG}`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => inputMode(page)).toBe("fine");
    const distance = await settleDistance(page);
    await page.mouse.move(200, 400);
    // The arrival plus a short dying tail…
    for (let i = 0; i < 12; i++) {
      await page.mouse.wheel(0, Math.max(2, Math.round(40 * Math.exp(-i / 5))));
      await page.waitForTimeout(60);
    }
    // …then the reader's own gesture, arriving larger than the tail, with NO pause first:
    // before 0378 the envelope was Infinity and this sat refused until the ceiling.
    await page.mouse.wheel(0, 60);
    await expect
      .poll(() => page.evaluate((d) => window.scrollY - d, distance), {
        timeout: 500,
      })
      .toBeGreaterThan(20);
  });

  // BACKLOG-0378 (John, 2026-10-05: "hold screen freeze way too long when scrolling manually
  // down from hero"). A wheel rolling on from the hero is the reader, not momentum: once the
  // arrival has landed it scrolls. This spec used to assert the freeze — released no EARLIER
  // than 1.4s, by the ceiling — and measured 4.0s of dead page on v1.0.4.
  test("a continuous wheel is the reader's: it scrolls as soon as the arrival lands, no freeze", async ({
    page,
  }) => {
    await page.goto(`/${SLUG}`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => inputMode(page)).toBe("fine");
    const distance = await settleDistance(page);
    await page.mouse.move(200, 400);
    const t0 = Date.now();
    let landedAt: number | null = null;
    let releasedAt: number | null = null;
    while (Date.now() - t0 < 5_000 && releasedAt === null) {
      await page.mouse.wheel(0, 30);
      await page.waitForTimeout(40);
      const y = await page.evaluate(() => window.scrollY);
      if (landedAt === null && Math.abs(y - distance) <= 1) landedAt = Date.now() - t0;
      if (releasedAt === null && y > distance + 50) releasedAt = Date.now() - t0;
    }
    // console: the measurement 0378 asks for, read in the run log
    console.log(`[0378] landed ${landedAt}ms, scrolling on at ${releasedAt}ms`);
    expect(releasedAt, "the page was still held after 5s of continuous wheel").not.toBeNull();
    expect(landedAt, "the arrival still lands on the content top first").not.toBeNull();
    expect(releasedAt! - landedAt!, "time held at the content top after landing").toBeLessThan(500);
  });

  test("a single mouse notch after the arrival scrolls the page", async ({ page }) => {
    await page.goto(`/${SLUG}`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => inputMode(page)).toBe("fine");
    const distance = await settleDistance(page);
    await page.mouse.move(200, 400);
    await page.mouse.wheel(0, 100);
    await expect
      .poll(() => page.evaluate((d) => Math.abs(window.scrollY - d), distance))
      .toBeLessThanOrEqual(1);
    const t = Date.now();
    await page.mouse.wheel(0, 100); // ONE notch (Cesar F8: this used to send two)
    await expect
      .poll(() => page.evaluate((d) => window.scrollY - d, distance), { timeout: 800 })
      .toBeGreaterThan(50);
    // console: the measurement 0378 asks for, read in the run log
    console.log(`[0378] one notch after landing scrolled within ${Date.now() - t}ms`);
    // …and STAYS there: a mouse notch is the reader's, the tail catch does not pull it back.
    await page.waitForTimeout(600);
    expect(await page.evaluate((d) => window.scrollY - d, distance)).toBeGreaterThan(50);
  });

  // BACKLOG-0380 N1 (Cesar's v1.0.5 review): a Mac mouse spun fast to leave the hero, then
  // rolled on slowly. The spin sets a high stream peak; the slow notches are too sparse for the
  // rate rule (gap > 120ms) and below the notch rule's 0.9 × that peak. Before the fix they were
  // held until a 600ms pause or the 4s ceiling, so a reader rolling steadily got a frozen page.
  test("a fast spin then slow, steady notches: the notches scroll once the arrival lands (0380 N1)", async ({
    page,
  }) => {
    await page.goto(`/${SLUG}`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => inputMode(page)).toBe("fine");
    const distance = await settleDistance(page);
    await page.mouse.move(200, 400);
    const t0 = Date.now();
    // Short enough to end before the glide lands (~500ms): a spin still running at the landing
    // is a continuous wheel, which the steady rule already releases.
    for (let i = 0; i < 6; i++) {
      await page.mouse.wheel(0, 120);
      await page.waitForTimeout(30);
    }
    // Slow notches, 200ms apart: never a 600ms pause, so the hand-lift rule cannot be what
    // releases them.
    let landedAt: number | null = null;
    let releasedAt: number | null = null;
    for (let i = 0; i < 12 && releasedAt === null; i++) {
      await page.waitForTimeout(200);
      await page.mouse.wheel(0, 40);
      const y = await page.evaluate(() => window.scrollY);
      if (landedAt === null && Math.abs(y - distance) <= 1) landedAt = Date.now() - t0;
      if (y > distance + 30) releasedAt = Date.now() - t0;
    }
    // console: the measurement 0380 asks for, read in the run log
    console.log(`[0380 N1] landed ${landedAt}ms, slow notches scrolling at ${releasedAt}ms`);
    expect(landedAt, "the arrival still lands on the content top first").not.toBeNull();
    expect(releasedAt, "slow notches were still held after 2.4s").not.toBeNull();
    expect(releasedAt! - landedAt!, "time the slow notches were held after landing").toBeLessThan(1_000);
  });

  // BACKLOG-0380 N2: the gap between two wheel events is the EVENTS' clock (`e.timeStamp`), not
  // the handler's. Two events the hardware made 100ms apart, delivered back to back after
  // main-thread work and not coalesced, used to read as 0ms apart (the 16ms floor), so the
  // second one's rate read ~6× too high and released the lock as a "new hand" mid-tail.
  // Synthetic events carry their creation time as `timeStamp`, which is how the queue is made;
  // they have no default action, so the decision is read from the `?hero-trace` log.
  test("two tail events queued behind main-thread work are judged by their own timestamps (0380 N2)", async ({
    page,
  }) => {
    const trace: string[] = [];
    page.on("console", (m) => {
      if (m.text().startsWith("[hero] wheel")) trace.push(m.text());
    });
    await page.goto(`/${SLUG}?hero-trace`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => inputMode(page)).toBe("fine");
    const distance = await settleDistance(page);
    await page.mouse.move(200, 400);
    // The flick, dense and decaying, carried on until the glide has landed, and one more tail
    // event, so the lock is judging a live stream — all inside the absorb cap (400ms)…
    await flickUntilLanded(page, distance);
    await page.mouse.wheel(0, 6);
    await page.waitForTimeout(40);
    trace.length = 0;
    // …then two events made 100ms apart and handled back to back.
    await page.evaluate(() => {
      const make = () => new WheelEvent("wheel", { deltaY: 6, cancelable: true, bubbles: true });
      const a = make();
      const until = performance.now() + 100;
      while (performance.now() < until) {
        /* main-thread work */
      }
      const b = make();
      window.dispatchEvent(a);
      window.dispatchEvent(b);
    });
    await expect.poll(() => trace.length).toBeGreaterThanOrEqual(2);
    // Both refused: the lock was still judging the tail when the pair arrived (the first one
    // proves it), and the second is the tail too, not a new hand.
    expect(trace[0], "the lock was not live when the pair arrived").toContain("refused");
    expect(trace[1], "the second queued event was read as a new hand").toContain("refused");
  });

  // Cesar's cold review, F1/F2/F8: real late momentum arrives in sparse, coalesced, jittering
  // events — 130–300ms apart, each carrying its whole gap's travel (12, 8, 16, 9, 9). A delta
  // envelope decayed by the gap read those as a new hand and leaked them; a rate does not.
  test("a late, sparse, jittering tail after the landing is still the tail: the page stays", async ({
    page,
  }) => {
    await page.goto(`/${SLUG}`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => inputMode(page)).toBe("fine");
    const distance = await settleDistance(page);
    await page.mouse.move(200, 400);
    // The flick: a dense decaying stream that carries through the glide…
    await flickUntilLanded(page, distance);
    // …then its late tail: sparse, coalesced, jittering (16 after 8). Inside the absorb cap
    // (2026-10-07): the 240–300ms events that followed here now arrive after it, and are the
    // reader's by the cap, whatever their shape.
    let maxY = 0;
    const late: Array<[number, number]> = [[70, 12], [80, 8], [90, 16]];
    for (const [gap, delta] of late) {
      await page.waitForTimeout(gap);
      await page.mouse.wheel(0, delta);
      maxY = Math.max(maxY, await page.evaluate(() => window.scrollY));
    }
    await page.waitForTimeout(800);
    expect(maxY - distance, "the late tail leaked past the content top").toBeLessThanOrEqual(1);
    await expect
      .poll(() => page.evaluate((d) => Math.abs(window.scrollY - d), distance))
      .toBeLessThanOrEqual(1);
  });
});

test.describe("coarse pointer — no gesture is ever refused", () => {
  test.skip(
    () => !isMobileProject(test.info().project.name),
    "needs a phone project (hasTouch → (pointer: coarse)) — see e2e/mobile-projects.ts",
  );

  test("the root resolves to coarse mode on an emulated phone", async ({
    page,
  }) => {
    await page.goto(`/${SLUG}`);
    await expect.poll(() => inputMode(page)).toBe("coarse");
  });

  test("AC-01: no touchmove is prevented at any position, in either direction", async ({
    page,
  }) => {
    await page.goto(`/${SLUG}`);
    await expect.poll(() => inputMode(page)).toBe("coarse");
    await page.evaluate(() => window.scrollTo(0, 0));
    const distance = await settleDistance(page);
    for (const y of [
      0,
      Math.round(distance / 2),
      Math.round(distance),
      Math.round(distance + 100),
      Math.round(distance + 800),
    ]) {
      await page.evaluate((top) => window.scrollTo(0, top), y);
      expect(await swipeToScrollDown(page), `down at ${y}`).toBe(true);
      expect(await swipeToScrollUp(page), `up at ${y}`).toBe(true);
    }
  });

  test("the settle is scroll-linked, the in-between is transient, and docked agrees with --hero-p", async ({
    page,
  }) => {
    await page.goto(`/${SLUG}`);
    await page.evaluate(() => window.scrollTo(0, 0));
    const distance = await settleDistance(page);
    await expect.poll(() => heroProgress(page)).toBe(0);
    expect(await isDocked(page)).toBe(false);

    // Mid-pull the fade tracks the finger — and then the page does not REST there (v0.9.70,
    // John: "scrolling doesn't put the user smoothly at the top of content"). A scroll that
    // ends in the in-between, heading down, glides on to the content top by itself.
    await page.evaluate(
      (top) => window.scrollTo(0, top),
      Math.ceil(distance / 2),
    );
    await expect.poll(() => heroProgress(page)).toBeGreaterThan(0.4);
    await expect.poll(() => heroProgress(page), { timeout: 5_000 }).toBe(1);
    await expect.poll(() => isDocked(page)).toBe(true);
    // Engines land on different integer neighbours of a fractional spacer; the dock snap
    // covers that. Within a pixel is "at the content top".
    await expect
      .poll(() => page.evaluate((d) => Math.abs(window.scrollY - d), distance))
      .toBeLessThanOrEqual(1);

    // Heading up from the content top and stopping in the in-between — the reader is not
    // left "lost in the in-between stages": the page glides back to the hero.
    await page.evaluate(
      (top) => window.scrollTo(0, top),
      Math.ceil(distance * 0.6),
    );
    await expect.poll(() => heroProgress(page), { timeout: 5_000 }).toBe(0);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
    expect(await isDocked(page)).toBe(false);

    await page.evaluate(
      (top) => window.scrollTo(0, top),
      Math.ceil(distance) + 50,
    );
    await expect.poll(() => heroProgress(page)).toBe(1);
    await expect.poll(() => isDocked(page)).toBe(true);

    // A finger never lands on a fractional spacer height exactly: one integer pixel short of
    // `distance` must still read as docked, with p snapped to 1 — otherwise the identity sits
    // in its column layout at the content top with the copy painting over its lower half.
    await page.evaluate(
      (top) => window.scrollTo(0, top),
      Math.floor(distance) - 1,
    );
    await expect.poll(() => heroProgress(page)).toBe(1);
    await expect.poll(() => isDocked(page)).toBe(true);

    // Back to the top re-reveals the hero: no floor, no latch, no 120svh void above the copy.
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => heroProgress(page)).toBe(0);
    await expect.poll(() => isDocked(page)).toBe(false);
  });

  test("the photograph leaves early on a phone: opacity 0 by p = 0.75 (Jony, v0.9.70)", async ({
    page,
  }) => {
    await page.goto(`/${SLUG}`);
    await expect.poll(() => inputMode(page)).toBe("coarse");
    const at = (p: string) =>
      page.evaluate((v) => {
        const h = document.querySelector<HTMLElement>(".tlr-hero")!;
        h.style.setProperty("--hero-p", v);
        return parseFloat(
          getComputedStyle(h.querySelector(".tlr-hero__image")!).opacity,
        );
      }, p);
    expect(await at("0")).toBe(1);
    expect(await at("0.5")).toBeCloseTo(0.3, 2);
    expect(await at("0.75")).toBe(0);
    expect(await at("1")).toBe(0);
  });

  test("the arrival gesture always lands at the content top, whatever its strength (v0.9.72)", async ({
    page,
  }) => {
    await page.goto(`/${SLUG}`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => inputMode(page)).toBe("coarse");
    const distance = await settleDistance(page);
    const vh = page.viewportSize()!.height;
    const atContentTop = () =>
      page.evaluate((d) => Math.abs(window.scrollY - d), distance);

    // From the hero at rest, momentum ends 200px past the content top → back to it.
    await page.evaluate(
      (top) => window.scrollTo(0, top),
      Math.round(distance) + 200,
    );
    await expect.poll(atContentTop, { timeout: 5_000 }).toBeLessThanOrEqual(1);

    // From the content top (not the hero), the same 200px is a reader moving on — untouched.
    await page.waitForTimeout(400);
    await page.evaluate(
      (top) => window.scrollTo(0, top),
      Math.round(distance) + 200,
    );
    await page.waitForTimeout(1_200);
    expect(await page.evaluate(() => Math.round(window.scrollY))).toBe(
      Math.round(distance) + 200,
    );

    // From the hero at rest, a HARD flick — a full viewport past — is still the arrival
    // (v0.9.72; the ¾-viewport hedge of v0.9.71 let it through and John's thumb said no).
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => heroProgress(page)).toBe(0);
    await page.waitForTimeout(400);
    await page.evaluate(
      (top) => window.scrollTo(0, top),
      Math.round(distance + vh),
    );
    await expect.poll(atContentTop, { timeout: 5_000 }).toBeLessThanOrEqual(1);
  });

  test("the glide is a landing, not a float: ~260ms, and a finger stops it (v0.9.72)", async ({
    page,
  }) => {
    await page.goto(`/${SLUG}`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => inputMode(page)).toBe("coarse");
    const distance = await settleDistance(page);
    await page.waitForTimeout(400);
    // A long correction — from a full viewport past the content top — completes well under
    // the second-plus the engine's own smooth scroll took for the same distance.
    const vh = page.viewportSize()!.height;
    const t0 = Date.now();
    await page.evaluate(
      (top) => window.scrollTo(0, top),
      Math.round(distance + vh),
    );
    await expect
      .poll(
        () => page.evaluate((d) => Math.abs(window.scrollY - d), distance),
        { timeout: 5_000 },
      )
      .toBeLessThanOrEqual(1);
    // scrollend latency + 260ms glide; the smooth scroll this replaced measured > 1s here.
    expect(Date.now() - t0).toBeLessThan(900);

    // A finger during the glide wins: move the page mid-glide and the glide must not
    // overwrite that position afterwards.
    await page.waitForTimeout(400);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => heroProgress(page)).toBe(0);
    await page.waitForTimeout(400);
    await page.evaluate(
      (top) => window.scrollTo(0, top),
      Math.round(distance + vh),
    );
    await page.waitForTimeout(120); // scrollend has fired, the glide is mid-flight
    const parked = Math.round(distance + vh + 300);
    await page.evaluate((top) => window.scrollTo(0, top), parked);
    await page.waitForTimeout(600);
    expect(await page.evaluate(() => Math.round(window.scrollY))).toBe(parked);
  });

  test("a tap anywhere on the resting hero goes to the content; a tap on a link does not (v0.9.71)", async ({
    page,
  }) => {
    await page.goto(`/${SLUG}`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => inputMode(page)).toBe("coarse");
    const distance = await settleDistance(page);
    const size = page.viewportSize()!;
    // Let the page be still first: a pointer landing within 150ms of a scroll event is the
    // stop-tap, deliberately ignored. Then somewhere on the photograph, away from the
    // identity, the nav toggle and the cue.
    await page.waitForTimeout(400);
    await page.touchscreen.tap(
      Math.round(size.width * 0.15),
      Math.round(size.height * 0.55),
    );
    await expect
      .poll(
        () => page.evaluate((d) => Math.abs(window.scrollY - d), distance),
        { timeout: 5_000 },
      )
      .toBeLessThanOrEqual(1);
    await expect.poll(() => isDocked(page)).toBe(true);

    // The identity is a link to "/": tapping it must navigate, not settle.
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => heroProgress(page)).toBe(0);
    await page.waitForTimeout(400);
    const identity = page.locator(".tlr-hero__identity");
    await expect(identity).toHaveAttribute("href", "/");
    await identity.tap();
    await page.waitForURL((u) => u.pathname === "/");
  });

  test("a tap that lands while the page is moving is a STOP, not a hero tap (v0.9.71)", async ({
    page,
  }) => {
    await page.goto(`/${SLUG}`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => inputMode(page)).toBe("coarse");
    const distance = await settleDistance(page);
    const size = page.viewportSize()!;
    await page.waitForTimeout(400);
    // Put the page in motion (a smooth scroll up into the in-between) and tap during it.
    await page.evaluate(
      (top) => window.scrollTo({ top, behavior: "smooth" }),
      Math.round(distance * 0.5),
    );
    await page.waitForTimeout(60);
    await page.touchscreen.tap(
      Math.round(size.width * 0.15),
      Math.round(size.height * 0.55),
    );
    // Whatever the settle does next is direction-based (heading down → content top); what
    // must NOT have happened is the tap itself being read as "go to content" from a moving
    // page — observable as: no second glide starting from rest. Assert the end state is one
    // of the two rests, i.e. the page is never left mid-way.
    await page.waitForTimeout(2_500);
    const y = await page.evaluate(() => window.scrollY);
    const atRest = Math.abs(y - distance) <= 1 || y === 0;
    expect(atRest, `page ended mid-way at ${y}`).toBe(true);
  });

  test("a cue tap lands in one glide, not a decaying stutter (v0.9.74)", async ({
    page,
  }) => {
    await page.goto(`/${SLUG}`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => inputMode(page)).toBe("coarse");
    const distance = await settleDistance(page);
    await page.waitForTimeout(400);
    // Sample every 50ms from the tap. On v0.9.72 the glide restarted on each of its own
    // scrollends — 288, 564, 666, 723, 755, 772… over 1.1s. One glide lands inside ~400ms
    // including scrollend latency, and never goes backwards.
    const t0 = Date.now();
    await page.locator(".tlr-hero__scrollcue").tap({ force: true });
    let landedAt: number | null = null;
    const trail: number[] = [];
    for (let i = 0; i < 24; i++) {
      await page.waitForTimeout(50);
      const y = await page.evaluate(() => window.scrollY);
      trail.push(Math.round(y));
      if (landedAt === null && Math.abs(y - distance) <= 1)
        landedAt = Date.now() - t0;
    }
    expect(landedAt, `never landed; trail ${trail.join(",")}`).not.toBeNull();
    expect(landedAt!, `landed late; trail ${trail.join(",")}`).toBeLessThan(
      600,
    );
    for (let i = 1; i < trail.length; i++)
      expect(trail[i]).toBeGreaterThanOrEqual(trail[i - 1] - 1);
  });

  test("the identity hands off at 0.4 of the pull — fades out, flips, fades in — and NOTHING else docks early (v0.9.74)", async ({
    page,
  }) => {
    for (const slug of [SLUG, TEXT_SLUG]) {
      await page.goto(`/${slug}`);
      await page.evaluate(() => window.scrollTo(0, 0));
      await expect.poll(() => inputMode(page)).toBe("coarse");
      const probe = (p: string) =>
        page.evaluate((v) => {
          const h = document.querySelector<HTMLElement>(".tlr-hero")!;
          h.style.setProperty("--hero-p", v);
          // the attribute is JS-driven; emulate the threshold the enhancer applies
          if (Number(v) >= 0.4) h.dataset.heroIdentityDocked = "";
          else delete h.dataset.heroIdentityDocked;
          const id = h.querySelector<HTMLElement>(".tlr-hero__identity")!;
          const comp = h.querySelector<HTMLElement>(".tlr-hero__composition");
          return {
            opacity: parseFloat(getComputedStyle(id).opacity),
            dir: getComputedStyle(id).flexDirection,
            docked: h.hasAttribute("data-hero-docked"),
            composition: comp ? getComputedStyle(comp).display : "n/a",
          };
        }, p);
      const at0 = await probe("0");
      expect(at0.opacity).toBe(1);
      expect(at0.dir).toBe("column");
      const at04 = await probe("0.4"); // the flip, while invisible
      expect(at04.opacity).toBe(0);
      expect(at04.dir).toBe("row");
      const at055 = await probe("0.55"); // horizontal mark fully in
      expect(at055.opacity).toBe(1);
      expect(at055.dir).toBe("row");
      // `docked` itself has NOT moved: the Text Hero's composition is still displayed at 0.55.
      expect(at055.docked).toBe(false);
      if (slug === TEXT_SLUG) expect(at055.composition).not.toBe("none");
      const at1 = await probe("1");
      expect(at1.opacity).toBe(1);
      expect(at1.dir).toBe("row");
    }
  });

  test("the enhancer sets the identity attribute at 0.4 during a real pull (v0.9.74)", async ({
    page,
  }) => {
    await page.goto(`/${SLUG}`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => inputMode(page)).toBe("coarse");
    const distance = await settleDistance(page);
    const identityDocked = () =>
      page.evaluate(() =>
        document
          .querySelector(".tlr-hero")!
          .hasAttribute("data-hero-identity-docked"),
      );
    // At rest the identity is the hero's stacked mark. One pull to the midpoint: the
    // attribute flips (0.4), and the settle carries the page on to the content top. (Two
    // pulls in a row raced the settle — the second could arrive after the first had landed
    // and read as a return to the hero, which is correct behaviour and a wrong test.)
    expect(await identityDocked()).toBe(false);
    await page.evaluate(
      (top) => window.scrollTo(0, top),
      Math.ceil(distance * 0.5),
    );
    await expect.poll(identityDocked).toBe(true);
    // …and the settle then carries it to the content top, where `docked` finally follows.
    await expect.poll(() => isDocked(page), { timeout: 5_000 }).toBe(true);
  });

  test("AC-02: reload from depth comes back scrollable, docked ⇔ p === 1", async ({
    page,
  }) => {
    await page.goto(`/${SLUG}`);
    await expect.poll(() => inputMode(page)).toBe("coarse");
    const distance = await settleDistance(page);
    await page.evaluate(
      (top) => window.scrollTo(0, top),
      Math.ceil(distance) + 600,
    );
    await page.reload();
    await page.waitForTimeout(500);
    expect(await swipeToScrollDown(page)).toBe(true);
    expect(await swipeToScrollUp(page)).toBe(true);
    // Whichever way the restore race went — hero re-armed at 0, or docked where the reader
    // was — the two state signals must say the same thing.
    const p = await heroProgress(page);
    expect(await isDocked(page)).toBe(p >= 1);
  });

  test("AC-03: back-navigation to the hero page accepts a gesture on the first attempt", async ({
    page,
  }) => {
    await page.goto(`/${SLUG}`);
    await expect.poll(() => inputMode(page)).toBe("coarse");
    const distance = await settleDistance(page);
    await page.evaluate(
      (top) => window.scrollTo(0, top),
      Math.ceil(distance) + 300,
    );
    await page.goto(`/${OTHER_SLUG}`);
    await page.goBack();
    await page.waitForTimeout(500);
    expect(await swipeToScrollDown(page)).toBe(true);
    expect(await swipeToScrollUp(page)).toBe(true);
    const p = await heroProgress(page);
    expect(await isDocked(page)).toBe(p >= 1);
    if (p >= 1) {
      const bandOpacity = await page.evaluate(
        () =>
          getComputedStyle(document.querySelector(".tlr-hero__band")!).opacity,
      );
      expect(Number(bandOpacity)).toBe(1);
    }
  });

  test("AC-04: a viewport-height change mid-page never lowers --hero-p or snaps the reader", async ({
    page,
  }) => {
    await page.goto(`/${SLUG}`);
    // WAIT FOR THE SETTLE TO ATTACH BEFORE SCROLLING (BACKLOG-0333). `goto` resolves on `load`,
    // and the enhancer is a lazy chunk the public bootstrap imports only once its deferred
    // module has run, so it can land AFTER `goto` returns. On a fresh navigation the enhancer
    // opens with `window.scrollTo(0, 0)` (hero-settle.ts, the `!honourIntent` branch), which
    // undoes a scroll made before it, and `--hero-p` then sits at 0 for good. On the full run's
    // warm browser `load` fired before the chunk was even requested, so this test lost the
    // race every time. `data-hero-input` is written after that reset, in the same task, so it
    // is the condition to wait on. The same wait guards coarse AC-01, AC-02 and AC-03.
    await expect.poll(() => inputMode(page)).toBe("coarse");
    const distance = await settleDistance(page);
    const restAt = Math.ceil(distance) + 400;
    // Get there the way a reader does — from the content top, not in one jump from the
    // hero, which since v0.9.71 is "the arrival overshot by 400px" and is caught.
    await page.evaluate((top) => window.scrollTo(0, top), Math.ceil(distance));
    await expect.poll(() => heroProgress(page)).toBe(1);
    await page.waitForTimeout(400);
    await page.evaluate((top) => window.scrollTo(0, top), restAt);
    await expect.poll(() => heroProgress(page)).toBe(1);
    const size = page.viewportSize()!;
    // The toolbar-collapse shape: the visible height grows by ~90px while the reader rests.
    await page.setViewportSize({ width: size.width, height: size.height + 90 });
    await page.waitForTimeout(400); // past the settle's 200ms resize debounce
    expect(await heroProgress(page)).toBe(1);
    // THE BROWSER MAY KEEP THE READER'S PLACE; THE SETTLE MAY NOT MOVE IT (BACKLOG-0382).
    // Emulation grows `svh` with the resize, so the spacer above the reader grows by 1.2 × 90
    // = 108px. What scrollY does next is the ENGINE's, not ours:
    //   • Chromium never scroll-anchors across a viewport resize: scrollY stays at restAt and
    //     the content moves up by the growth.
    //   • WebKit's CSS scroll anchoring SOMETIMES applies (it depends on whether WebKit had
    //     picked an anchor node when the resize laid out): scrollY moves to restAt + growth
    //     and the content stays exactly where the reader was. Measured: 4 of 50 repeats, and
    //     0 of 40 with `overflow-anchor: none` on the root. That was the whole flake: the
    //     assertion demanded the un-anchored outcome, and both are the browser keeping still.
    // A snap by the settle lands on `distance` (the dock) or 0 (the hero), which neither is.
    const growth = (await settleDistance(page)) - distance;
    const offset = (await page.evaluate(() => window.scrollY)) - restAt;
    const anchored = Math.abs(offset - growth) <= 1;
    // Which one this run got, so a repeat count can show both branches were exercised.
    test.info().annotations.push({ type: "0382 scroll", description: offset === 0 ? "held" : `anchored +${offset}` });
    expect(
      offset === 0 || anchored,
      `scrollY moved by ${offset}px; the spacer grew ${growth}px (0 = held, ${Math.round(growth)} = WebKit's anchoring)`,
    ).toBe(true);
    // What this does NOT prove: that `svh` holds still under a real toolbar collapse.
    // Emulation resizes the small viewport along with the large one, so no Playwright
    // resize imitates a toolbar; that half of AC-04 is John's device check (AC-05).
  });
});

// BACKLOG-0142 — the docked wordmark must not vanish at exactly p = 1 when its docked endpoint
// is a `min()` (a lockup site's `--tlr-lockup-band-size` is one). Chromium computed the old
// `A - (A - min()) * p` as 0px at p = 1 while WebKit gave 24.67px — two engines, two docked
// headers, for six weeks. The fixture site has no lockup subtitle, so the `min()` endpoint is
// set here by hand: the property under test is the FORMULA's shape, on every lane.
test.describe("the docked wordmark survives a min() endpoint at p = 1 (BACKLOG-0142)", () => {
  test("font-size at p = 1 equals the docked endpoint, not 0", async ({
    page,
  }) => {
    await page.goto(`/${SLUG}`);
    await expect.poll(() => inputMode(page)).not.toBeUndefined();
    const sizes = await page.evaluate(() => {
      const hero = document.querySelector<HTMLElement>(".tlr-hero")!;
      const name = hero.querySelector<HTMLElement>(".tlr-hero__name")!;
      hero.style.setProperty(
        "--hero-identity-name-docked",
        "min(2.25rem, calc(32px / 1.2972))",
      );
      const at = (p: string) => {
        hero.style.setProperty("--hero-p", p);
        return parseFloat(getComputedStyle(name).fontSize);
      };
      return { rest: at("0"), nearly: at("0.9999"), docked: at("1") };
    });
    // Continuous at the end: p = 1 lands where p = 0.9999 was heading, not at 0. (No claim
    // about rest vs docked — the fixture site's rest size happens to be the smaller.)
    expect(sizes.docked).toBeGreaterThan(20);
    expect(Math.abs(sizes.docked - sizes.nearly)).toBeLessThan(0.05);
    expect(sizes.rest).toBeGreaterThan(0);
  });
});

// BACKLOG-0142, THE REAL PATH. The formula test above proves the arithmetic; this proves the
// header. A site WITH a subtitle takes `--tlr-lockup-band-size` (a `min()`) as its docked
// endpoint through `.tlr-hero:has(.tlr-lockup__sub)` — the exact route johnhiemstra.com took
// to a 0px wordmark on Chromium. The fixture site has no subtitle, so the spec sets one,
// docks, asserts what a reader would see, and puts the setting back. On the old formula this
// is red on the chromium lanes and green on webkit-mobile — the engine split, as a test result.
test.describe("a lockup site's docked wordmark is rendered inside the band (BACKLOG-0142)", () => {
  let previousSubtitle: string | null = null;

  test.beforeAll(async ({ playwright, baseURL }) => {
    const request = await playwright.request.newContext({
      baseURL,
      storageState: "e2e/.auth/admin.json",
    });
    const current = await request.get("/api/site-settings");
    await expectOk(current, "site settings unreadable");
    previousSubtitle = (
      (await current.json()) as { site_subtitle: string | null }
    ).site_subtitle;
    const res = await request.put("/api/site-settings", {
      data: { site_subtitle: "Creative" },
    });
    expect(res.ok(), `could not set site_subtitle: ${res.status()}`).toBe(true);
    await request.dispose();
  });

  test.afterAll(async ({ playwright, baseURL }) => {
    const request = await playwright.request.newContext({
      baseURL,
      storageState: "e2e/.auth/admin.json",
    });
    await request.put("/api/site-settings", {
      data: { site_subtitle: previousSubtitle },
    });
    await request.dispose();
  });

  test("docked: the wordmark has a size, a width, and sits within the 50px band", async ({
    page,
  }) => {
    await page.goto(`/${SLUG}`);
    await expect.poll(() => inputMode(page)).not.toBeUndefined();
    await expect(
      page.locator(".tlr-hero__identity .tlr-lockup__sub"),
    ).toHaveText("Creative");
    const distance = await settleDistance(page);
    await page.evaluate(
      (top) => window.scrollTo(0, top),
      Math.ceil(distance) + 20,
    );
    await expect.poll(() => heroProgress(page), { timeout: 5_000 }).toBe(1);
    await expect.poll(() => isDocked(page)).toBe(true);

    const seen = await page.evaluate(() => {
      const name = document.querySelector<HTMLElement>(".tlr-hero__name")!;
      const box = name.getBoundingClientRect();
      const bandSize = parseFloat(
        getComputedStyle(
          document.querySelector(".tlr-site-name-text .tlr-lockup") ?? name,
        ).fontSize,
      );
      return {
        fontSize: parseFloat(getComputedStyle(name).fontSize),
        width: box.width,
        top: box.top,
        bottom: box.bottom,
        bandSize,
      };
    });
    // The 0px collapse is the bug; anything a reader can see is the pass.
    expect(seen.fontSize, "wordmark font-size at dock").toBeGreaterThan(12);
    expect(seen.width, "wordmark width at dock").toBeGreaterThan(40);
    // And it is IN the band, not hanging out of it: the identity is centred at 25px.
    expect(seen.top).toBeGreaterThanOrEqual(0);
    expect(seen.bottom).toBeLessThanOrEqual(50);
  });
});
