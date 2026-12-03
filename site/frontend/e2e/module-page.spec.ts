import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { ADMIN_STATE } from "./admin-state";

// A required field's accessible name carries its "*" marker, so `getByLabel("Name", { exact: true })`
// matches nothing on one. Anchored, with the optional marker — the core suite's idiom
// (workbench-admin-lists.spec.ts).
const label = (text: string) => new RegExp(`^${text}\\*?$`, "i");

// MOD-06 (choose-from-module feed source) + MOD-07 (docked module-page title) instance
// e2e. Runs on a --module providers instance: providers declares its "all" module feed,
// so the "Module" data source lights up (in a no-module instance it stays disabled — the
// honest-empty case, covered by the backend + scaffold suites). One shared serial session
// so the per-test login limiter (5/60s) is never tripped (house idiom).

const STAMP = Date.now().toString().slice(-6);
const FEED = `mod${STAMP}`;

test.describe.configure({ mode: "serial" });

let context: BrowserContext;
let page: Page;

test.beforeAll(async ({ browser }) => {
  // Authenticated from the suite's ONE login (auth.setup.ts → ADMIN_STATE). A module spec that
  // signs in itself spends one of `login_limiter`'s 5/60s, and once several do, the rest 429 —
  // surfacing as `page.fill("#email")` timing out rather than as an auth error.
  context = await browser.newContext({ storageState: ADMIN_STATE });
  page = await context.newPage();
});

test.afterAll(async () => {
  await context.close();
});

test("MOD-06: the Module data source lights up and a module feed configures + saves", async () => {
  // Configure a feed on the seeded 'about' page (a plain navigation page).
  await page.goto("/workbench/about/feeds");
  await page.getByRole("button", { name: "+Feed" }).click();
  const panel = page.getByRole("dialog", { name: /new feed/i });
  await expect(panel).toBeVisible();

  // AC-MOD06.01/02: with providers installed AND declaring a feed, the "Module" data source
  // is present and ENABLED (a no-module instance shows it disabled — honest-empty).
  const moduleSource = panel.getByRole("radio", { name: "Module" });
  await expect(moduleSource).toBeEnabled();
  await moduleSource.click();

  // AC-MOD06.03: pick the module, then its feed BY LABEL (never a URL — structural no-URL).
  const moduleSelect = panel.getByRole("combobox", { name: "Module" });
  await moduleSelect.click();
  await page.getByRole("option", { name: /providers/i }).click();
  const feedSelect = panel.getByRole("combobox", { name: "Feed" });
  await feedSelect.click();
  await page.getByRole("option", { name: /all providers/i }).click();

  // The feed's name field is "Display Title" since BIND-01 (2026-08-17); its Reference (ID)
  // auto-derives from it (FeedsEditor D-05).
  await panel.getByLabel(label("Display Title")).fill(FEED);

  // Done enables once the module feed is complete (module + feed_ref + name), then closes.
  const done = panel.getByRole("button", { name: /^done$/i });
  await expect(done).toBeEnabled();
  await done.click();
  await expect(panel).toBeHidden();

  // The feed row carries a "Module" source badge.
  const row = page.getByRole("row", { name: new RegExp(FEED, "i") });
  await expect(row).toBeVisible();
  await expect(row.getByText("Module", { exact: true })).toBeVisible();
});

test("the public module page keeps its title in the column (MOD-07 rescinded 2026-08-11)", async () => {
  // MOD-07 docked this title into the sticky header band. John rescinded it (1e56834e: "a page
  // title and a module item's section label both stay in the column at every width"), because a
  // docked label rendered across the wordmark and the pillar nav. The contract now is the
  // reverse, so assert that: a plain display title, never the docked class, never fixed.
  await page.goto("/providers");
  const h1 = page.locator("h1.tlr-page-title-display");
  await expect(h1).toBeVisible();
  await expect(h1).toHaveText(/providers/i);
  await expect(h1).not.toHaveClass(/tlr-page-title-docked/);
  expect(await h1.evaluate((el) => getComputedStyle(el).position)).not.toBe("fixed");

  // The module surface (the provider directory) renders below it.
  await expect(page.getByRole("main")).toBeVisible();
});
