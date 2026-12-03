import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { ADMIN_STATE } from "./admin-state";

// A required field's accessible name carries its "*" marker, so `getByLabel("Name", { exact: true })`
// matches nothing on one. Anchored, with the optional marker — the core suite's idiom
// (workbench-admin-lists.spec.ts).
const label = (text: string) => new RegExp(`^${text}\\*?$`, "i");

// Instance e2e for the Providers module (MOD-01 admin + MOD-05 placements), PP-14. jsdom
// can't exercise the module page mount, the SidePanel form, or the autocomplete Select —
// only a real browser against a running --module providers instance can (this is exactly
// the layer that caught the collapsed-Table scroller that typecheck was blind to). The
// scaffold vendors this spec into the instance's e2e/ dir (module-install), so it runs in
// any providers instance; point E2E_BASE_URL at that instance (the truth loop is :8081 for
// the placements instance, :8080 for the default demo).
//
// One login for the whole file (shared serial session) so the per-test login limiter
// (5/60s) is never tripped — the house e2e idiom (reference: e2e login-429).


// Unique per run so re-runs against the same instance never collide on a slug/name.
const STAMP = Date.now().toString().slice(-6);
const TAG = `E2E Feed ${STAMP}`;
const PROVIDER = `E2E Provider ${STAMP}`;
const ADMIN = "/workbench/providers/module"; // the providers module page's admin tab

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

test("seed a core tag to place providers into", async () => {
  // Tags is Content's fifth tab (ADR-0105); open it the way an author does.
  await page.goto("/workbench/content/tags");
  await page.getByRole("button", { name: "+Tag" }).click();
  const dialog = page.getByRole("dialog", { name: /new tag/i });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel(label("Name")).fill(TAG);
  await dialog.getByLabel(/accent color/i).fill("#1E2A38"); // slug auto-derives from name
  await dialog.getByRole("button", { name: /create tag/i }).click();
  await expect(page.getByRole("row", { name: new RegExp(TAG, "i") })).toBeVisible();
});

test("the module page mounts the providers admin Table (not off-brand chrome)", async () => {
  // Guards the module-mount + the .tlr-admin-module flex-fill fix (the collapsed
  // scroller regression): the admin renders a real, visible Table on the module tab.
  await page.goto(ADMIN);
  await expect(page.getByRole("table")).toBeVisible();
  await expect(page.getByRole("button", { name: "+Provider" })).toBeVisible();
});

test("create a provider via +Provider → it appears in the Table", async () => {
  await page.goto(ADMIN);
  await page.getByRole("button", { name: "+Provider" }).click();
  const dialog = page.getByRole("dialog", { name: /new provider/i });
  await expect(dialog).toBeVisible();

  // FORMS-02: the save is disabled until the form is valid AND dirty.
  const create = dialog.getByRole("button", { name: /create provider/i });
  await expect(create).toBeDisabled();
  await dialog.getByLabel(label("Name")).fill(PROVIDER);
  await expect(create).toBeEnabled();
  await create.click();

  await expect(dialog).toBeHidden();
  const row = page.getByRole("row", { name: new RegExp(PROVIDER, "i") });
  await expect(row).toBeVisible();
  await expect(row.locator(".tlr-page-title")).toHaveText(PROVIDER); // brand serif name cell
});

test("place the provider in the feed tag, and the placement round-trips", async () => {
  await page.goto(ADMIN);
  const row = page.getByRole("row", { name: new RegExp(PROVIDER, "i") });
  await row.getByRole("button", { name: /^edit$/i }).click();
  const dialog = page.getByRole("dialog", { name: /edit provider/i });
  await expect(dialog).toBeVisible();

  // The placements control is the "Appears in these feeds" section (MOD-05) — an
  // autocomplete Select over the core Page Tags. Scope to that section: Regions is its
  // own Select in the field column above, and is also a combobox. (Services was a third
  // until 2026-08-10, when its per-provider control was withheld from the UI — the data
  // still round-trips, there is simply no control for it.)
  const placements = dialog.locator("section").filter({ hasText: "Appears in these feeds" });
  const combo = placements.getByRole("combobox");
  await combo.click();
  await combo.fill(TAG); // type-to-filter the core-tag list to our seeded tag
  await page.getByRole("option", { name: TAG }).click();

  // A placement chip carries the `#` signifier (a SITE tag / where it PUBLISHES).
  await expect(dialog.getByText(`#${TAG}`)).toBeVisible();

  // Persist, then reopen the panel — the placement survives the round-trip.
  await dialog.getByRole("button", { name: /save changes/i }).click();
  await expect(dialog).toBeHidden();

  await row.getByRole("button", { name: /^edit$/i }).click();
  const reopened = page.getByRole("dialog", { name: /edit provider/i });
  await expect(reopened.getByText(`#${TAG}`)).toBeVisible();
});
