import { expect, test, type Page } from "@playwright/test";

// E2E for the EDT-01 admin-list consistency pass (ADR-0031): Tags + Feeds on the shared
// Table primitive — SidePanel create/edit, the Garamond first column, global search, the
// expandable Feeds composer, and the on-brand empty state.
//
// Bucket F (fixed 2026-07-26, tests still quarantined — see below). This file used to
// build its OWN BrowserContext in beforeAll and log in by hand. That was right when every
// spec logged in per test, and became the defect the moment the suite moved to a shared
// storageState (e2e/auth.setup.ts): the bespoke context collided with it and every test
// died on "Target page, context or browser has been closed", taking all six down with it.
// The standard `page` fixture already arrives authenticated, so the hand-rolled login was
// not merely redundant.
//
// VERIFIED 2026-07-26 (the green full run that comment asked for). Dropping the bespoke
// context was necessary but NOT sufficient — the second cause was SESSION contamination.
//
// `UserSession.sub` is the PRIMARY KEY (models/user_sessions.py): there is exactly ONE
// session row per user. `login.spec.ts` signs in three times and `sliding-session.spec.ts`
// signs in twice and deliberately logs out — all as the same admin — so by the time this
// file runs (it is the only spec sorting after them) the shared `storageState` token has
// been superseded and then deleted.
//
// It did not look like an auth failure, which is why it stayed unexplained: GET /api/tags
// is PUBLIC, so every read still returned 200 while every WRITE 401'd. The symptom was
// "Tags: New tag" not finding its row, and the create dialog closing as if it had
// succeeded. Passes alone, fails in the full run — cross-spec contamination of the
// SESSION, not of the pages. That is precisely why the 2026-07-25 page-normalisation
// experiment for "Bucket D" returned ~zero: it was resetting the wrong shared resource.
//
// TWO fixes were tried and rejected before the one that shipped, both recorded so nobody
// repeats them:
//   1. Moving login/sliding-session into a project that runs LAST turned sliding-session:62
//      red — the idle logout stopped firing once that spec left its original position.
//      Trading one green enforced test for five is not a fix.
//   2. Re-authenticating in this file's `beforeEach` hit the `login_limiter` (5 per 60s),
//      which login.spec (3 logins) and sliding-session (2) have already spent. It failed
//      with a 429 on the second test.
// What shipped instead moves THIS file EARLIER — a `chromium-admin-lists` project that
// runs before the main one — so it holds a live session and every other spec, including
// sliding-session, keeps its exact current position and conditions.
// Five of the six are now enforced. The sixth (Feeds) is Bucket C — see its own note.

// A unique tag per run so re-runs against the same instance never collide on the slug.
const STAMP = Date.now().toString().slice(-5);
const TAG = `E2E Tag ${STAMP}`;

// Serial: the tests share one tag, created by the first and edited/deleted by later ones.
test.describe.configure({ mode: "serial" });

/**
 * A field label, tolerating the required marker.
 *
 * `getByLabel("Name", { exact: true })` matches NOTHING on a required field, and the reason
 * is worth stating once rather than rediscovering: our `Label` primitive renders the red
 * asterisk as a real text node marked `aria-hidden="true"`, so the label's textContent is
 * `"Name*"`. That is CORRECT for users — the accessible-name computation honours
 * `aria-hidden`, so a screen reader announces "Name", and the control carries `required`
 * separately. But Playwright's `getByLabel` matches the label's TEXT CONTENT and does not
 * run accname, so it sees the asterisk and an exact match fails.
 *
 * Anchored rather than a bare substring: `getByLabel("Name")` unanchored would also match a
 * "Full name" or "Display name" field the moment a panel grows one, and the failure would
 * be an ambiguous-locator error a long way from this line.
 */
const label = (text: string) => new RegExp(`^${text}\\*?$`, "i");

// Tags is Content's fifth tab (ADR-0105; it was a pullout behind the Pages seam from
// 2026-09-02). Open it the way an author does: Content, then Tags.
async function openTags(page: Page) {
  await page.goto("/workbench");
  await page
    .getByRole("navigation", { name: "Content sections" })
    .getByRole("link", { name: "Tags" })
    .click();
  await expect(page).toHaveURL(/\/workbench\/content\/tags$/);
  await expect(page.getByRole("button", { name: "+Tag" })).toBeVisible();
}

test("Tags: New tag via toolbar SidePanel; row shows the Garamond name + swatch", async ({ page }) => {
  await openTags(page);
  await expect(page.getByRole("table")).toBeVisible();

  await page.getByRole("button", { name: "+Tag" }).click(); // standardized add control
  const dialog = page.getByRole("dialog", { name: /new tag/i });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel(label("Name")).fill(TAG);
  await dialog.getByLabel(/accent color/i).fill("#1E2A38"); // slug auto-derives from name
  await dialog.getByRole("button", { name: /create tag/i }).click();

  // Redirect re-renders the list; the new row shows the name in the brand display serif
  // (.tlr-page-title) with the accent swatch beside it — the shared admin-list voice.
  const row = page.getByRole("row", { name: new RegExp(TAG, "i") });
  await expect(row).toBeVisible();
  await expect(row.locator(".tlr-page-title")).toHaveText(TAG);
  await expect(row.locator(".tlr-admin-tag-swatch")).toBeVisible();
});

test("Tags: Edit via the row SidePanel updates the accent color and persists", async ({ page }) => {
  await openTags(page);
  const row = page.getByRole("row", { name: new RegExp(TAG, "i") });
  await row.getByRole("button", { name: /^edit$/i }).click();

  const dialog = page.getByRole("dialog", { name: /edit tag/i }); // generic header, not the row data
  await expect(dialog).toBeVisible();
  await dialog.getByLabel(/accent color/i).fill("#7A1F1F");
  await dialog.getByRole("button", { name: /save changes/i }).click();

  // The update settles and the panel closes; the swatch reflects the new color.
  await expect(page.getByRole("dialog", { name: /edit/i })).toBeHidden();

  // `toHaveCSS`, NOT `toHaveAttribute("style", …)` — and the difference is a flake this cost
  // us (BACKLOG-0027, 2026-08-07). The component renders `style={{ backgroundColor: t.color }}`.
  // Once the browser has parsed that declaration, reading it back gives the normalised
  // `rgb(122, 31, 31)`; the RAW attribute is whatever wrote it last, and the server writes
  // `background-color:#7A1F1F` — unspaced, still hex. So the old assertion passed only when
  // hydration had run AND the revalidation had landed, and it read SERVER markup otherwise:
  //
  //     Expected pattern: /122,\s*31,\s*31/
  //     Received string:  "background-color:#1E2A38"
  //
  // `#1E2A38` there is Navy, the tag's colour BEFORE the edit — so the real signal was "the row
  // has not caught up yet", and the regex turned that into a report about a colour format. The
  // failure landed in the FIRST project of the dependency chain and took 117 of 126 tests with
  // it, which is how one racing assertion hid 93% of the suite.
  //
  // `toHaveCSS` reads computed style, so it is indifferent to how the declaration was
  // serialised, and it retries on Playwright's own polling until the update actually arrives.
  // That is the fact this test means to check: the swatch IS the new colour.
  await expect(row.locator(".tlr-admin-tag-swatch")).toHaveCSS(
    "background-color",
    "rgb(122, 31, 31)", // #7A1F1F
  );
});

test("Tags: clicking the name (first column) opens the edit panel", async ({ page }) => {
  await openTags(page);
  const row = page.getByRole("row", { name: new RegExp(TAG, "i") });
  // The first-column name is itself a button (ADR-0031 first-column-activation policy) —
  // it's the first button in the row, and opens the same edit panel as the Edit control.
  await row.getByRole("button").first().click();
  await expect(page.getByRole("dialog", { name: /edit tag/i })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: /edit/i })).toBeHidden();
});

test("Tags: global search narrows the list, and no match shows the on-brand empty line", async ({ page }) => {
  await openTags(page);
  // The tab's one Table and its own search.
  const band = page.locator(".tlr-admin-tabpanel");
  const search = band.getByPlaceholder("Search…");
  const count = band.locator('p[aria-live="polite"]').first();

  await search.fill(TAG);
  await expect(page.getByRole("row", { name: new RegExp(TAG, "i") })).toBeVisible();
  await expect(count).toContainText("1");

  await search.fill("zzz-no-such-tag-zzz");
  await expect(band.getByText("No tags yet.")).toBeVisible(); // the single on-brand line
});

// STILL QUARANTINED — Bucket C, and the only one of these six that is genuinely broken.
// Measured 2026-07-26 on a cold instance, running this spec ALONE (so session
// contamination is excluded): the `+Feed` dialog opens and is visible, then
// `getByLabel("Name")` times out at 30s. The dialog is no longer a Name+URL form — the
// feeds surface now leads with a KIND selector (rss / static / module, and
// reviews / custom; app/routes/workbench.$slug.feeds.tsx:56-68). So this is a changed
// FLOW, not a renamed label, and rewriting it is real work rather than a selector swap.
// The other five tests in this file are enforced as of this commit.
test("Users: New user opens the create SidePanel", async ({ page }) => {
  await page.goto("/workbench/users");
  await expect(page.getByRole("table")).toBeVisible();
  await page.getByRole("button", { name: "+User" }).click();
  await expect(page.getByRole("dialog", { name: /new user/i })).toBeVisible();
});
