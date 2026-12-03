import { expect, test, type Page } from "@playwright/test";

import { expectNoSeriousA11yViolations } from "./axe";

// BACKLOG-0265 S5 — the Statements list, the statement page, the Closed stamp and the print
// stylesheet that makes print-to-PDF the PDF (Jen's strategy §S5, Jony §5, §7.4, §8).
//
// NO page.route MOCKING, for the reason workbench-analytics.spec.ts gives: the data arrives
// through route LOADERS in the SSR server, so the browser never requests /api/analytics/*.
//
// This file runs on the default Tier 3's EMPTY ledger (PR #240): the list's empty state and the
// honest statuses. Everything that needs a CLOSED month — the list's rows and links, the
// statement's outline, the stamp's once-only motion, the print sheet — is in
// `workbench-analytics.ledger-data.spec.ts`, the opt-in `chromium-ledger-data` project on a
// seeded instance. Figures are the backend suite's job (test_statement_csv_is_byte_identical_on_refetch).

const LIST = "Statements · Source: server log";

async function openList(page: Page) {
  // Audience → Statements (ADR-0105; the one-page tab's fourth "period" before).
  await page.goto("/workbench/audience/statements");
  await expect(page.getByRole("heading", { level: 1, name: "Statements" })).toBeVisible();
  return page.getByRole("region", { name: LIST });
}

test.use({ video: "on" });

test("with no closed month, the list says so, names the first, and offers no download", async ({
  page,
}) => {
  // The default Tier 3 instance is cold: recording began this month, so no month has closed. The
  // list says when the first statement will exist, and offers nothing to download or print —
  // no table, no CSV, no PDF link, no invented month (PR #240: empty state is a first-class view).
  const list = await openList(page);
  await expect(
    page.getByRole("navigation", { name: "Audience sections" }).getByRole("link", { name: "Statements" }),
  ).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("navigation", { name: "Traffic period" })).toHaveCount(0);
  await expect(
    list.getByText(
      /^No closed months yet\. Your first statement, for [A-Z][a-z]+ \d{4}, closes on [A-Z][a-z]+ 1, \d{4}\.$/,
    ),
  ).toBeVisible();
  await expect(list.getByRole("table")).toHaveCount(0);
  await expect(list.getByRole("link", { name: /as CSV$|print or save as PDF$/ })).toHaveCount(0);
  await expectNoSeriousA11yViolations(page, ".tlr-admin-tabpanel");
});

test("honest statuses: a malformed month is 404, the open month is 409, each in words", async ({ page }) => {
  const bad = await page.goto("/workbench/audience/statements/2026-13");
  expect(bad?.status()).toBe(404);
  await expect(page.getByText("That address isn't a statement month.")).toBeVisible();

  const open = new Date().toISOString().slice(0, 7); // the month still being recorded (UTC)
  const res = await page.goto(`/workbench/audience/statements/${open}`);
  expect(res?.status()).toBe(409);
  await expect(
    page.getByText(/is still open\. Its statement is issued after it closes, on [A-Z][a-z]+ 1\./),
  ).toBeVisible();
});
