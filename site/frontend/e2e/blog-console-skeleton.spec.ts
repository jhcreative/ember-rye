/**
 * BACKLOG-0451 — the Posts console loads behind a skeleton of its own rows (PQ-33).
 *
 *   AC-2  while the posts load: the toolbar, six skeleton rows at the real 110px row height with a
 *         90×90 thumbnail block; when the data lands nothing moves (layout shift 0, measured).
 *   AC-3  a load under 150ms never shows the skeleton (here: it is not visible before 150ms).
 *   AC-4  aria-busy and one status line while loading; reduced motion stops the ripple.
 *
 * The posts request is held by the test, so "while loading" is a state the test controls, not a
 * race it hopes to win. Needs the blog module (vendored into the instance by the scaffold).
 */
import { expect, test, type Page } from "@playwright/test";

const POSTS = "**/api/modules/blog/admin/posts";

/** Hold the console's posts request until released; with `body`, answer it with that instead. */
async function holdPosts(page: Page, body?: unknown) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  await page.route(POSTS, async (route) => {
    await gate;
    if (body === undefined) await route.continue();
    else await route.fulfill({ json: body });
  });
  return release;
}

/** Start counting layout shift now; read it with `shiftSoFar`. */
async function watchShift(page: Page) {
  await page.evaluate(() => {
    (window as unknown as { __shift: number }).__shift = 0;
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as unknown as {
        value: number;
        hadRecentInput: boolean;
      }[])
        if (!e.hadRecentInput)
          (window as unknown as { __shift: number }).__shift += e.value;
    }).observe({ type: "layout-shift", buffered: false });
  });
}
const shiftSoFar = (page: Page) =>
  page.evaluate(() => (window as unknown as { __shift: number }).__shift);

test("AC-2/AC-4: the console draws its own rows while the posts load, then nothing moves", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const release = await holdPosts(page);
  await page.goto("/workbench/blog/module");

  const skeleton = page.locator(
    "table.tlr-admin-table tbody tr[aria-hidden='true']",
  );
  await expect(skeleton).toHaveCount(6);
  await expect(skeleton.first()).toBeVisible(); // past the 150ms hold
  await expect(
    page.getByRole("status").filter({ hasText: "Loading posts…" }),
  ).toHaveCount(1);
  await expect(page.locator("[aria-busy='true']")).toHaveCount(1);
  // The toolbar is there with its +Post while the rows load.
  await expect(page.getByRole("button", { name: "+Post" })).toBeVisible();

  const shape = await page.evaluate(() => {
    const row = document.querySelector<HTMLElement>(
      "table.tlr-admin-table tbody tr[aria-hidden='true']",
    )!;
    const thumb = row
      .querySelector<HTMLElement>("[class*='skeleton-thumb']")!
      .getBoundingClientRect();
    return {
      rowHeight: row.getBoundingClientRect().height,
      thumb: [thumb.width, thumb.height],
    };
  });
  expect(shape.rowHeight).toBeGreaterThanOrEqual(110);
  expect(shape.thumb).toEqual([90, 90]);

  // Arrival: no layout shift, and the header and toolbar stay where they were.
  const before = await page.evaluate(() => {
    (window as unknown as { __shift: number }).__shift = 0;
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as unknown as {
        value: number;
        hadRecentInput: boolean;
      }[])
        if (!e.hadRecentInput)
          (window as unknown as { __shift: number }).__shift += e.value;
    }).observe({ type: "layout-shift", buffered: false });
    return [
      document
        .querySelector("table.tlr-admin-table thead")!
        .getBoundingClientRect().top,
    ];
  });
  release();
  await expect(skeleton).toHaveCount(0);
  await expect(page.locator("[aria-busy='true']")).toHaveCount(0);
  const after = await page.evaluate(() => [
    document
      .querySelector("table.tlr-admin-table thead")!
      .getBoundingClientRect().top,
  ]);
  expect(after).toEqual(before); // the header and the rows under it do not move down or up
  // Exactly 0: every column left of Tags has a fixed floor (BlogAdmin.tsx, John 2026-10-31).
  // Under auto widths it measured 0.0044 with long titles, Status and Tags moving up to 350px.
  expect(
    await page.evaluate(
      () => (window as unknown as { __shift: number }).__shift,
    ),
  ).toBe(0);
});

test("AC-2: a blog with no posts lands without a shift too", async ({
  page,
}) => {
  // Found by the v1.1.4 Tier 3 run (2026-11-01): with no rows, the thumbnail column had nothing
  // to hold it once the skeleton went, collapsed to its padding, and moved every column 90px left.
  await page.setViewportSize({ width: 1440, height: 900 });
  const release = await holdPosts(page, { items: [] });
  await page.goto("/workbench/blog/module");
  const skeleton = page.locator(
    "table.tlr-admin-table tbody tr[aria-hidden='true']",
  );
  await expect(skeleton.first()).toBeVisible();
  await page.waitForTimeout(300);
  await watchShift(page);
  release();
  await expect(skeleton).toHaveCount(0);
  await expect(page.getByText("No posts yet")).toBeVisible();
  await page.waitForTimeout(300);
  expect(await shiftSoFar(page)).toBe(0);
});

test("AC-3: a load under 150ms never shows the skeleton", async ({ page }) => {
  const release = await holdPosts(page);
  await page.goto("/workbench/blog/module");
  const rows = page.locator(
    "table.tlr-admin-table tbody tr[aria-hidden='true']",
  );
  await expect(rows).toHaveCount(6);
  // In the DOM from the first frame, transparent for the first 150ms: a fast load swaps it out
  // before anyone sees it.
  const opacity = await rows.first().evaluate((el) => {
    const a = el.getAnimations()[0];
    a.pause();
    a.currentTime = 100;
    return getComputedStyle(el).opacity;
  });
  expect(opacity).toBe("0");
  release();
});

test("AC-4: reduced motion keeps the shape and stops the ripple", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const release = await holdPosts(page);
  await page.goto("/workbench/blog/module");
  const bar = page
    .locator(
      "table.tlr-admin-table tbody tr[aria-hidden='true'] [class*='skeleton-line']",
    )
    .first();
  await expect(bar).toBeVisible();
  expect(await bar.evaluate((el) => getComputedStyle(el).animationName)).toBe(
    "none",
  );
  release();
});
