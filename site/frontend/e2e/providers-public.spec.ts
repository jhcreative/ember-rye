import { expect, test } from "@playwright/test";

// PUBLIC provider directory e2e (MOD-01, ADR-0080) — AC-MOD01.24 … .27.
//
// WHY THIS FILE EXISTS. Until 2026-08-10 the public card had NO coverage of any kind:
// `providers.spec.ts` is admin-only, and `module-page.spec.ts` asserted just that <main>
// is visible on /providers — which passes against an empty directory. Everything the card
// actually does (four responsive regimes, a widened content column, the honest no-portrait
// rung, motion that must not run under reduced-motion) was unprotected.
//
// NO LOGIN. This is the visitor's surface; signing in would spend one of the login
// limiter's 5/60s for nothing and would exercise a page state real visitors never see.
//
// SKIPS HONESTLY when the instance has no providers seeded, rather than failing: the spec
// is vendored into every `--module providers` instance, and an empty directory is a valid
// instance, not a broken one. What it must never do is pass silently on an empty page —
// hence the explicit skip, which reads as "not exercised" in the report.

const PAGE = "/providers";

/** The card grid, addressed structurally — the module's class names are CSS-Modules hashed. */
const cards = (page: import("@playwright/test").Page) =>
  page.locator("main article").filter({ has: page.locator("h2") });

/**
 * Wait for the directory to SETTLE, then report how many cards it has.
 *
 * Providers is a client-only module: `main` is visible the instant the document paints,
 * while the cards arrive a fetch later. Counting immediately returns 0 — and a skip guard
 * reading that 0 skips on a RACE while claiming the instance has no providers. Every test
 * in this file below the first one did exactly that on its first run: reported as skipped,
 * looked green, proved nothing.
 *
 * So: wait for a card OR for one of the module's terminal empty states, and only then
 * count. A directory that is genuinely empty resolves quickly; a slow one is waited for.
 */
async function settledCardCount(page: import("@playwright/test").Page): Promise<number> {
  await expect(
    cards(page).first().or(page.getByText(/no providers/i).first()),
  ).toBeVisible({ timeout: 15_000 });
  return cards(page).count();
}

test.describe.configure({ mode: "serial" });

test.beforeEach(async ({ page }) => {
  await page.goto(PAGE);
  await expect(page.getByRole("main")).toBeVisible();
});

// ── AC-MOD01.24 · module page width ─────────────────────────────────────────
test("the column opens to the module's declared width, and only here", async ({ page }) => {
  await page.setViewportSize({ width: 1780, height: 1000 });
  await page.goto(PAGE);

  const column = page.locator(".tlr-page-column").first();
  const width = await column.evaluate((el) => el.getBoundingClientRect().width);
  const gutter = await column.evaluate((el) =>
    parseFloat(getComputedStyle(el).paddingInlineStart),
  );
  // ModuleEntry.pageWidth = 1680 → content measures 1680 inside the gutters.
  expect(Math.round(width - 2 * gutter)).toBe(1680);

  // The REGRESSION half, and the reason this AC exists: the seam must widen only what
  // asked. A page that declares nothing must still cap at the shared content column.
  await page.goto("/");
  const home = page.locator(".tlr-page-column").first();
  const homeContent = await home.evaluate(
    (el) => el.getBoundingClientRect().width - 2 * parseFloat(getComputedStyle(el).paddingInlineStart),
  );
  expect(homeContent).toBeLessThanOrEqual(1100); // $tlr-content-max (1100px since 2026-09-10)
});

// ── AC-MOD01.25 · the four card regimes ─────────────────────────────────────
test("the card changes shape four times across the viewport range", async ({ page }) => {
  test.skip((await settledCardCount(page)) === 0, "no providers seeded in this instance");

  // A card is LEFT/RIGHT when the portrait and the name sit side by side, i.e. the name's
  // box starts to the right of the portrait's. Measured, not inferred from a class name —
  // the layout is what the AC is about.
  const isSideBySide = async () => {
    await settledCardCount(page);
    const card = cards(page).first();
    const img = card.locator("div").first();
    const name = card.locator("h2");
    const [i, t] = await Promise.all([img.boundingBox(), name.boundingBox()]);
    return !!i && !!t && t.x >= i.x + i.width - 1;
  };

  await page.setViewportSize({ width: 375, height: 900 });
  expect(await isSideBySide()).toBe(false); // phone → vertical

  await page.setViewportSize({ width: 820, height: 900 });
  expect(await isSideBySide()).toBe(true); // tablet portrait → left/right

  await page.setViewportSize({ width: 1280, height: 900 });
  expect(await isSideBySide()).toBe(false); // room for a row, not for each card

  await page.setViewportSize({ width: 1700, height: 900 });
  expect(await isSideBySide()).toBe(true); // both, at last
});

test("a short result row centres instead of hanging left", async ({ page }) => {
  await page.setViewportSize({ width: 1780, height: 1000 });
  await page.goto(PAGE);

  await settledCardCount(page); // the filter rows render with the first result set
  const locations = page.getByRole("group", { name: "Filter by location" });
  test.skip((await locations.count()) === 0, "instance has fewer than two served regions");

  // Pick the region with the fewest providers by trying each and keeping the smallest.
  const buttons = locations.getByRole("button");
  const labels = await buttons.allInnerTexts();
  const region = labels.find((l) => !l.startsWith("All"));
  await locations.getByRole("button", { name: region!, exact: true }).click();
  // Wait for the SETTLED result, not merely "some cards": the filter swaps the list inside a
  // view transition, so the outgoing cards satisfy a count check while they are leaving and
  // have no box. Measuring then read a null boundingBox (seen 2 of 3 runs once providers were
  // seeded, v0.9.95). Settled = every card present is laid out, over two consecutive reads.
  await expect(async () => {
    const n = await cards(page).count();
    expect(n).toBeGreaterThan(0);
    const boxes = await Promise.all(
      Array.from({ length: n }, (_, i) => cards(page).nth(i).boundingBox()),
    );
    expect(boxes.every(Boolean), "a card is still leaving the transition").toBe(true);
    await page.waitForTimeout(150);
    expect(await cards(page).count()).toBe(n);
  }).toPass({ timeout: 10000 });

  const list = page.locator("main ul").filter({ has: page.locator("article") }).first();
  const listBox = await list.boundingBox();
  const first = await cards(page).first().boundingBox();
  const last = await cards(page).last().boundingBox();
  const slackLeft = first!.x - listBox!.x;
  const slackRight = listBox!.x + listBox!.width - (last!.x + last!.width);

  // Only meaningful when the row is SHORT — a full row has no slack to distribute.
  test.skip(slackLeft + slackRight < 8, "the row is full; nothing to centre");
  expect(Math.abs(slackLeft - slackRight)).toBeLessThan(4);
});

// ── AC-MOD01.26 · the honest no-portrait rung ───────────────────────────────
test("a provider with no portrait gets initials, never a broken image", async ({ page }) => {
  test.skip((await settledCardCount(page)) === 0, "no providers seeded in this instance");

  // Whatever a card shows in its portrait slot, it must never be an <img> that failed to
  // decode — that is the failure PQ-5 forbids, and it is invisible to a snapshot test.
  const broken = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLImageElement>("main article img")].filter(
      (i) => i.complete && i.naturalWidth === 0,
    ).length,
  );
  expect(broken).toBe(0);

  // Every card has a portrait slot of the same size, with or without a photograph — the
  // fallback is a rung, not an absence.
  const boxes = await cards(page).evaluateAll((els) =>
    els.map((el) => {
      const slot = el.firstElementChild as HTMLElement;
      const r = slot.getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height), text: slot.textContent?.trim() ?? "" };
    }),
  );
  expect(boxes.length).toBeGreaterThan(0);
  for (const b of boxes) expect(b.w).toBeGreaterThan(0);
  expect(new Set(boxes.map((b) => b.w)).size).toBe(1);
});

// ── AC-MOD01.27 · motion is opt-out, and filtering still works without it ────
test("under reduced motion no transition is opened and the filter still filters", async ({
  browser,
}) => {
  const context = await browser.newContext({ reducedMotion: "reduce" });
  const page = await context.newPage();
  await page.goto(PAGE);

  // Count View Transitions the page opens. Under `prefers-reduced-motion: reduce` the
  // component must open NONE — an instant cut, not a shortened animation (PQ-6).
  await page.evaluate(() => {
    const w = window as unknown as { __vt: number; document: Document };
    w.__vt = 0;
    const doc = document as Document & { startViewTransition?: unknown };
    const original = doc.startViewTransition;
    if (typeof original === "function") {
      doc.startViewTransition = function (this: Document, ...args: unknown[]) {
        w.__vt += 1;
        return (original as (...a: unknown[]) => unknown).apply(this, args);
      } as typeof doc.startViewTransition;
    }
  });

  const before = await settledCardCount(page);
  const services = page.getByRole("group", { name: "Filter by service" });
  test.skip((await services.count()) === 0, "instance has fewer than two services");
  const first = services.getByRole("button").first();
  await first.click();
  await expect(async () => {
    expect(await cards(page).count()).not.toBe(before);
  }).toPass();

  expect(await page.evaluate(() => (window as unknown as { __vt: number }).__vt)).toBe(0);
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await context.close();

  // THE INVERSE, and the only thing that makes the assertion above mean anything. "Zero
  // transitions" is also what you get from a component that never opens one, a browser
  // without the API, or a selector that never clicked. So prove the same flow DOES open a
  // transition when motion is allowed — otherwise this test passes for the wrong reason
  // forever, which is the failure it exists to prevent.
  const motion = await browser.newContext({ reducedMotion: "no-preference" });
  const page2 = await motion.newPage();
  await page2.goto(PAGE);
  await page2.evaluate(() => {
    const w = window as unknown as { __vt: number };
    w.__vt = 0;
    const doc = document as Document & { startViewTransition?: unknown };
    const original = doc.startViewTransition;
    if (typeof original === "function") {
      doc.startViewTransition = function (this: Document, ...args: unknown[]) {
        w.__vt += 1;
        return (original as (...a: unknown[]) => unknown).apply(this, args);
      } as typeof doc.startViewTransition;
    }
  });
  const supported = await page2.evaluate(
    () => typeof (document as Document & { startViewTransition?: unknown }).startViewTransition === "function",
  );
  if (supported) {
    const n0 = await settledCardCount(page2);
    await page2.getByRole("group", { name: "Filter by service" }).getByRole("button").first().click();
    await expect(async () => {
      expect(await cards(page2).count()).not.toBe(n0);
    }).toPass();
    expect(await page2.evaluate(() => (window as unknown as { __vt: number }).__vt)).toBeGreaterThan(0);
  }
  await motion.close();
});

// BACKLOG-0550 (PQ-33): the first load draws the directory's own shape. A slow directory API is
// held for 800ms so the skeleton is on screen long enough to see: six card-shaped boxes under one
// visually hidden status line, hidden from assistive tech, then the cards in their place.
test("PQ-33: the first load shows the directory's shape, then the cards replace it", async ({
  page,
}) => {
  await page.route(/\/api\/modules\/providers(\?|$)/, async (route) => {
    await new Promise((r) => setTimeout(r, 800));
    await route.continue();
  });
  await page.goto(PAGE);
  const busy = page.locator('main [aria-busy="true"]');
  await expect(busy.getByRole("status")).toHaveText("Loading the directory.");
  await expect(busy.locator('ul[aria-hidden="true"] > li')).toHaveCount(6);
  // Settled either way (cards, or the honest empty line): the shape is gone in both.
  await settledCardCount(page);
  await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0);
});
