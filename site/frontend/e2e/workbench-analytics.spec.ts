import { expect, test, type Page } from "@playwright/test";

import { expectNoSeriousA11yViolations } from "./axe";
import { CHART_OFF, TRAFFIC_TABLE_ONLY } from "./traffic-view";

// BACKLOG-0265 S3 — the Traffic tab, PP-14 instance e2e (Jen's strategy §S3, Jony's §8).
//
// NO page.route MOCKING, AND WHY. This tab's data arrives through the route LOADER, which runs
// in the SSR server: the browser never requests /api/analytics/*, so a browser-side route
// intercept has nothing to catch. The spec therefore runs against a stack whose backend
// answers the traffic endpoints (S2) — the integration pass — and asserts STRUCTURE that holds
// for any data: twelve rows, UTC on every line, pressed state, the one-keystroke table, calm
// under reduced motion. Counts are the backend suite's job (test_every_class_sums_to_the_raw_count).

const HERO = "What reached your site · Source: server log";

function hero(page: Page) {
  return page.getByRole("region", { name: HERO });
}
function rows(page: Page) {
  return hero(page).locator("button[aria-pressed]");
}

async function open(page: Page, period = "7d") {
  await page.goto(`/workbench/audience?period=${period}`);
  await expect(page.getByRole("heading", { level: 1, name: "Traffic" })).toBeVisible();
}

test.use({ video: "on" });

test("Traffic is Audience's first tab, and Audience is the Workbench bar's last (ADR-0105)", async ({
  page,
}) => {
  await open(page);
  const bar = page.getByRole("navigation", { name: "Editor sections" });
  expect(await bar.getByRole("link").allInnerTexts()).toEqual(["Content", "Site", "Users", "Audience"]);
  await expect(bar.getByRole("link", { name: "Audience" })).toHaveAttribute("aria-current", "page");
  const row = page.getByRole("navigation", { name: "Audience sections" });
  await expect(row.getByRole("link").first()).toHaveText("Traffic");
  await expect(row.getByRole("link", { name: "Traffic" })).toHaveAttribute("aria-current", "page");
});

test("every period draws one row per class — never one stacked area — and says UTC", async ({ page }) => {
  test.fixme(TRAFFIC_TABLE_ONLY, CHART_OFF); // BACKLOG-0214 reason: the Traffic chart is off for now
  for (const [period, label, ticks] of [
    ["today", "Today", /^00$/],
    ["7d", "7 days", /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d+$/],
    ["30d", "30 days", /^[A-Z][a-z]{2} \d+$/],
  ] as const) {
    await open(page, period);
    const nav = page.getByRole("navigation", { name: "Traffic period" });
    await expect(nav.getByRole("link")).toHaveCount(3);
    await expect(nav.getByRole("link", { name: label })).toHaveAttribute("aria-current", "page");
    await expect(rows(page)).toHaveCount(12);
    // Twelve row charts plus the one shared time axis, drawn in the same Trend frame (0284).
    await expect(hero(page).locator("svg")).toHaveCount(13);
    await expect(page.getByText(/times in UTC/)).toBeVisible();
    await expect(hero(page).getByText("UTC", { exact: true })).toBeVisible();
    // Today is hourly, 7d and 30d are daily: the axis's first label says which.
    // The shared time axis (a row's own ticks are its y scale since BACKLOG-0284).
    const first = (
      await hero(page).locator("[class*='_axisTicks_'] [class*='_tick_']").first().textContent()
    )?.trim();
    expect(first, `${period} axis`).toMatch(ticks);
  }
});

test("a row filters on click or Enter, a second activation clears, and the URL carries it", async ({
  page,
}) => {
  test.fixme(TRAFFIC_TABLE_ONLY, CHART_OFF); // BACKLOG-0214 reason: the Traffic chart is off for now
  await open(page);
  const answer = rows(page).filter({ hasText: "AI fetching for an answer" });
  await answer.click();
  await expect(answer).toHaveAttribute("aria-pressed", "true");
  await expect(page).toHaveURL(/[?&]class=ai_answer/);
  await expect(hero(page).getByText('Filtered to "AI fetching for an answer".')).toBeVisible();
  await expect(rows(page).and(page.locator("[aria-pressed='true']"))).toHaveCount(1);
  await answer.click();
  await expect(answer).toHaveAttribute("aria-pressed", "false");
  await expect(page).not.toHaveURL(/class=/);

  const broken = rows(page).filter({ hasText: "Broken links people hit" });
  await broken.focus();
  await page.keyboard.press("Enter");
  await expect(broken).toHaveAttribute("aria-pressed", "true");
  await hero(page).getByRole("button", { name: "Clear filter" }).click();
  await expect(broken).toHaveAttribute("aria-pressed", "false");
  // The filter's effect on the views below (explorer narrowing) arrives with S4.
});

test("the table is one keystroke away, and focus stays on the toggle", async ({ page }) => {
  test.fixme(TRAFFIC_TABLE_ONLY, CHART_OFF); // BACKLOG-0214 reason: the Traffic chart is off for now
  await open(page);
  const toggle = hero(page).getByRole("button", { name: "Show as table" });
  await expect(toggle).toHaveAttribute("aria-keyshortcuts", "t");
  // The toggle is the section's first focusable element.
  await rows(page).first().focus();
  await page.keyboard.press("Shift+Tab");
  await expect(toggle).toBeFocused();

  await page.keyboard.press("t");
  const table = hero(page).getByRole("table");
  await expect(table).toBeVisible();
  await expect(table.locator("caption")).toContainText("(UTC). Source: server log.");
  await expect(table.locator("tbody th[scope='row']")).toHaveCount(12);
  await expect(hero(page).getByRole("button", { name: "Show as chart" })).toBeFocused();
  await expect(hero(page).getByText("Showing traffic as a table, 12 rows")).toBeAttached();

  await page.keyboard.press("t");
  await expect(hero(page).getByRole("button", { name: "Show as table" })).toBeFocused();
  await expect(rows(page)).toHaveCount(12);
});

test("reduced motion: the lines are simply there", async ({ browser }, testInfo) => {
  test.fixme(TRAFFIC_TABLE_ONLY, CHART_OFF); // BACKLOG-0214 reason: the Traffic chart is off for now
  const ctx = await browser.newContext({
    storageState: testInfo.project.use.storageState,
    baseURL: testInfo.project.use.baseURL,
    reducedMotion: "reduce",
  });
  const page = await ctx.newPage();
  try {
    await open(page, "today");
    const names = await hero(page)
      .locator("svg, [class*='_dot_']")
      .evaluateAll((els) => els.map((el) => getComputedStyle(el).animationName));
    expect(names.length).toBeGreaterThanOrEqual(12);
    expect(names.every((n) => n === "none")).toBe(true);
  } finally {
    await ctx.close();
  }
});

test("axe: no serious WCAG 2.1 AA violation on any period", async ({ page }) => {
  for (const period of ["today", "7d", "30d"]) {
    await open(page, period);
    await expectNoSeriousA11yViolations(page, ".tlr-admin-tabpanel");
  }
});
