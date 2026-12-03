import { expect, test, type Page } from "@playwright/test";

import { expectNoSeriousA11yViolations } from "./axe";

// BACKLOG-0265 S4 — the crawl matrix, the 404 ledger, "Add redirect" and the request explorer
// (Jen's strategy §S4, Jony §3–§4, §8). PP-14 instance e2e, in S3's style.
//
// NO page.route MOCKING, AND WHY (same as workbench-analytics.spec.ts): the data arrives through
// the route LOADER on the SSR server, so a browser-side intercept has nothing to catch. The spec
// runs against a stack whose backend answers the analytics endpoints (S2) and asserts STRUCTURE
// that holds for any data. Where a test needs a row (a page-shaped 404, a page to redirect to),
// it FAILS with the reason if the instance has none — the seeded log (P-7) must supply one; a
// skip would be a green run that tested nothing.
//

const MATRIX = /Who can find each page/;
const LEDGER = /Pages that weren.t there/;

// Each view is its own Audience tab since ADR-0105: the matrix on Crawlers, the ledger on Not
// found, the explorer under the chart on Traffic. The query (window, class, AI view) is the same.
const TAB = {
  traffic: ["", "Traffic"],
  crawlers: ["/crawlers", "Crawlers"],
  notFound: ["/not-found", "Not found"],
};
async function open(page: Page, query = "period=7d", tab: keyof typeof TAB = "crawlers") {
  const [path, heading] = TAB[tab];
  await page.goto(`/workbench/audience${path}?${query}`);
  await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
}
const matrix = (page: Page) => page.getByRole("region", { name: MATRIX });
const ledger = (page: Page) => page.getByRole("region", { name: LEDGER });

test.use({ video: "on" });

test("the matrix is a real table over the last 30 days, and it reads as text only (0363)", async ({ page }) => {
  await open(page, "period=today");
  const m = matrix(page);
  await expect(m.getByRole("heading", { name: /Last 30 days/ })).toBeVisible();
  const table = m.getByRole("table");
  await expect(table.locator("caption")).toContainText("in the last 30 days");
  await expect(table.locator("thead th[scope='col']")).toHaveCount(9);
  await expect(m.locator("[role='grid']")).toHaveCount(0);

  // BACKLOG-0363 (John, 2026-10-05): "make 'text' the only view and get rid of 'marks' option
  // altogether". No toggle, no T shortcut, no 16×16 marks, no non-OK corner.
  await expect(m.getByRole("button", { name: /Show as (text|marks)/ })).toHaveCount(0);
  await expect(m.locator("[aria-keyshortcuts]")).toHaveCount(0);
  await expect(m.locator("[class*='_mark_'], [class*='_bad_'], [data-recency]")).toHaveCount(0);
  await m.getByRole("heading", { name: /Last 30 days/ }).focus();
  await page.keyboard.press("t");
  await expect(m.getByText(/Showing the map as/)).toHaveCount(0);
  // Every cell has words: the short form a sighted reader sees ("today", "3d", "–"; blank is the
  // finding, so an empty ledger shows none) and the full words a screen reader hears, always.
  const first = table.locator("tbody tr").first().locator("td").first();
  await expect(first).toContainText(/^(today!?|\d+d!?)?Google\w*, /);
  await expect(table.locator("td span[aria-hidden='true']:empty"), "no empty mark-like box").toHaveCount(0);
});

test("the AI toggle swaps the AI columns without leaving the page, and the URL keeps it", async ({
  page,
}) => {
  await open(page);
  const m = matrix(page);
  await m.getByRole("radio", { name: "Training crawls" }).click();
  await expect(page).toHaveURL(/[?&]ai=training/);
  await expect(m.locator("caption")).toContainText("AI training crawls");
  await m.getByRole("radio", { name: "Answer fetches" }).click();
  await expect(m.locator("caption")).toContainText("AI answer fetches");
});

test("the hero's filter reaches the matrix and the ledger (§2.8)", async ({ page }) => {
  // Set on Traffic, carried by the Audience tab links to the tab that reads it.
  await open(page, "period=7d&class=search", "traffic");
  await page
    .getByRole("navigation", { name: "Audience sections" })
    .getByRole("link", { name: "Crawlers" })
    .click();
  await expect(page).toHaveURL(/\/workbench\/audience\/crawlers\?period=7d&class=search$/);
  await open(page, "period=7d&class=search");
  await expect(matrix(page).getByText("Showing search engines only.")).toBeVisible();
  await expect(matrix(page).locator("thead th[scope='col'][aria-hidden='true']")).toHaveCount(5);

  await open(page, "period=7d&class=ai_training&ai=answer");
  await expect(matrix(page).locator("caption")).toContainText("AI training crawls");

  await open(page, "period=7d&class=broken", "notFound");
  await expect(ledger(page).getByText("Attack probes, held")).toHaveCount(0);
  await open(page, "period=7d&class=people_pages", "notFound");
  await expect(ledger(page).getByText("This only covers pages that weren't there.")).toBeVisible();
});

test("no link in the ledger leaves this site (Orly M-5)", async ({ page }) => {
  await open(page, "period=7d", "notFound");
  const origin = new URL(page.url()).origin;
  const hrefs = await ledger(page)
    .locator("a[href]")
    .evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).href));
  for (const href of hrefs) expect(new URL(href).origin, href).toBe(origin);
});

test("an empty Not found tab says so, offers nothing to redirect, and invents no rows", async ({
  page,
}) => {
  // The default Tier 3 instance is cold: nothing has been hit, so nothing is broken. The ledger
  // says exactly that for both of its lists, and there is no row, count or "Add redirect" to act
  // on. (Adding a redirect from a recorded 404 is the ledger-data spec's.)
  await open(page, "period=7d", "notFound");
  const l = ledger(page);
  await expect(l.getByText("No one hit a broken link in this period.")).toBeVisible();
  await expect(l.getByText("No attack probes in this period.")).toBeVisible();
  await expect(l.getByRole("button", { name: "Add redirect" })).toHaveCount(0);
  // No recorded path anywhere: every path cell carries its full path in `title` (the Add redirect
  // row's `from`), so zero of them is zero rows of fact, whatever wraps the empty-state line.
  await expect(l.locator("tbody span[title]")).toHaveCount(0);
  await expectNoSeriousA11yViolations(page, ".tlr-admin-tabpanel");
});

test("the request explorer loads when opened and carries the hero's filter", async ({ page }) => {
  await open(page, "period=7d&class=ai_answer", "traffic");
  // A link on the period switch's line, opening a wide side panel (John, 2026-10-02).
  const region = page.getByRole("dialog", { name: "Every request" });
  await expect(region).toBeHidden();
  await page.getByRole("button", { name: "Request explorer" }).click();
  await expect(region).toBeVisible();
  const table = region.getByRole("table");
  await expect(table).toBeVisible();
  await expect(table.locator("caption")).toContainText("Source: server log.");
  await expect(region.getByRole("button", { name: /Filter/ })).toContainText("1");
});

test("axe: no serious WCAG 2.1 AA violation in the S4 sections, desktop and filtered", async ({ page }) => {
  for (const q of ["period=7d", "period=30d&ai=training", "period=7d&class=search"]) {
    for (const tab of ["crawlers", "notFound"] as const) {
      await open(page, q, tab);
      await expectNoSeriousA11yViolations(page, ".tlr-admin-tabpanel");
    }
  }
});
