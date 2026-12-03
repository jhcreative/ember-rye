import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

import { WCAG_AA_TAGS } from "./axe";

// FEEDS-04 — a feed placed in a primitive.
//
// WHY THESE ARE E2E AND NOT UNIT TESTS. The render is a pure string function and IS unit
// tested (render-page.server.test.ts) — what cannot be asserted there is everything that
// happens after the string reaches a browser: whether the enhancer finds a mount that a
// BLOCK generated rather than an author, whether a real <dialog> gets created, whether the
// authored copy is hidden, and whether the JS-off path renders the rows inline. ALT-03's
// own test strategy recorded the same split ("five found by real instances, none by unit
// tests"), and this is the first block-generated mount, so the discovery half is new.
//
// Fixture: /e2e-feed-panel, provisioned in fixtures.setup.ts — a blocks-mode page with one
// media block, placement "panel", bound to a static/custom feed of two records.

const PAGE = "/e2e-feed-panel";

test("a BLOCK-generated mount is discovered and becomes a real dialog (AC-1)", async ({
  page,
}) => {
  await page.goto(PAGE);

  // The trigger is rendered by the block and is a <button> — never an <a>, which is what
  // keeps Orly's L-1 (a link trigger swallowing cmd-click) unreachable from this path.
  const trigger = page.locator("button.tlr-feed-trigger");
  await expect(trigger).toHaveText("Book a call");

  // The enhancer hid the authored container and created a dialog. Both facts matter: a
  // mount that is found but not hidden renders the rows twice on the page.
  const mount = page.locator("[data-tlr-primitive='side-panel']");
  await expect(mount).toBeHidden();
  const dialog = page.locator("dialog:not(#tlr-nav-panel)");
  await expect(dialog).toHaveCount(1);
  await expect(dialog).not.toBeVisible();
});

test("the trigger opens the panel, Escape closes it (AC-2)", async ({ page }) => {
  await page.goto(PAGE);
  const dialog = page.locator("dialog:not(#tlr-nav-panel)");

  await page.locator("button.tlr-feed-trigger").click();
  await expect(dialog).toBeVisible();

  // The panel carries the block's title and intro, and BOTH records as rows.
  await expect(dialog.getByText("Book a call")).toBeVisible();
  await expect(dialog.getByText("15 minutes, by video.")).toBeVisible();
  await expect(dialog.locator(".tlr-feed-row")).toHaveCount(2);

  // Each row links to its OWN deep link — the whole reason the feature exists. These two
  // differ in their final path segment, which is exactly the case a shared link would hide.
  await expect(
    dialog.locator("a[href$='/staff_member/36/treatment/20']"),
  ).toHaveCount(1);
  await expect(
    dialog.locator("a[href$='/staff_member/2/treatment/173']"),
  ).toHaveCount(1);

  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
});

test("a record's markup renders inert inside the panel (BP-6)", async ({ page }) => {
  await page.goto(PAGE);
  await page.locator("button.tlr-feed-trigger").click();
  const dialog = page.locator("dialog:not(#tlr-nav-panel)");

  // The value survives the escape → innerHTML-copy → re-insert round trip AS TEXT. That
  // round trip is the reason this assertion is here and not only in the unit test: the
  // enhancer re-inserts the mount's children through dangerouslySetInnerHTML, and the claim
  // that serialization re-escapes text nodes is worth proving in a real browser once.
  await expect(dialog.getByText("alert(1)")).toBeVisible();
  expect(await dialog.locator("script").count()).toBe(0);
});

test("no duplicate ids reach the document (the popover class of bug)", async ({ page }) => {
  await page.goto(PAGE);
  // The enhancer COPIES the mount's innerHTML and hides the original, so both live in the
  // document — any id inside a mount would exist twice. The row card carries none, which is
  // what makes that unreachable rather than merely avoided. Asserted here because a later
  // "let's put the intro back" would reintroduce it silently.
  const dupes = await page.evaluate(() => {
    const ids = [...document.querySelectorAll("[id]")].map((el) => el.id);
    return ids.filter((id, i) => id && ids.indexOf(id) !== i);
  });
  expect(dupes).toEqual([]);
});

test("with JavaScript off the rows render inline and every link works (AC-3)", async ({
  browser,
}) => {
  // THE PROPERTY WORTH GUARDING. A <dialog> is display:none until showModal() and the
  // ENHANCER is what hides the authored div — so with no JavaScript the mount is simply a
  // div of rows on the page. The fallback is not a second code path we maintain; it is the
  // absence of one, and this test is what stops someone "fixing" it into existence.
  const ctx = await browser.newContext({ javaScriptEnabled: false });
  const page = await ctx.newPage();
  await page.goto(PAGE);

  await expect(page.locator("dialog:not(#tlr-nav-panel)")).toHaveCount(0);
  await expect(page.locator(".tlr-feed-row")).toHaveCount(2);
  await expect(
    page.locator("a[href$='/staff_member/2/treatment/173']"),
  ).toHaveCount(1);
  await ctx.close();
});

test("the open panel has no serious or critical accessibility violations (PQ-6)", async ({
  page,
}) => {
  await page.goto(PAGE);
  await page.locator("button.tlr-feed-trigger").click();
  await expect(page.locator("dialog:not(#tlr-nav-panel)")).toBeVisible();
  // Let the slide-in settle: sampling mid-fade produced a false contrast failure once
  // already (the guard recorded in e2e/axe.ts).
  await page.waitForTimeout(400);

  const results = await new AxeBuilder({ page })
    .withTags([...WCAG_AA_TAGS])
    .analyze();
  const bad = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
  expect(bad.map((v) => v.id)).toEqual([]);
});
