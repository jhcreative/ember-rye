import { expect, test, type Page } from "@playwright/test";
import { expectNoSeriousA11yViolations } from "./axe";

// BACKLOG-0018 — automated WCAG 2.1 AA coverage for the media library.
//
// This surface lost its coverage more completely than any other: PR #118 deleted
// `images-tab.spec.ts` OUTRIGHT, because every test in it was quarantined and a file of
// nothing but `test.fixme` protects nothing while still costing CI time to skip. Correct
// on its own terms — and it left the media library with no browser-level a11y assertion
// at all, which the headline "53 → 14 skips" hid completely.
//
// NOT a restoration of that 381-line file, for two reasons. Its behavioural tests
// (sub-tab switching, the loud/quiet CTA, upload round-trips, gallery editing) belong to
// their own story, and carried machinery this scan does not need — including a
// `docker exec … TRUNCATE media` step to observe the empty state, a hard dependency on a
// live container name. More decisively: **the surface it described no longer exists.**
// The old spec drove an `Images | Galleries` Segmented sub-tab bar; the Media tab now
// renders both panes at once, as sibling sections. A verbatim restore would have failed
// on a `strict mode violation: resolved to 2 elements` and read as a broken test rather
// than as coverage. Authored fresh against the current DOM, per risk: each pane an
// author reaches, scanned once, with its content actually expanded.
//
// THE INCIDENT THIS FILE CAUSED, and how it was closed (BACKLOG-0018 → BACKLOG-0020).
//
// Adding this one spec — which passes on its own, touches no shared fixture and asserts
// nothing about auth — turned **13 unrelated tests red with 401s**, and cost a full bisect
// (2026-08-06). Every one of them passed in isolation, which is what made it expensive: the
// specs were fine; the suite ORDER was not.
//
// The mechanism: Playwright partitions tests into worker groups by their `use` options and, at
// `workers: 1`, runs one whole group before the other. `login.spec.ts` and
// `sliding-session.spec.ts` DESTROY the shared admin session on purpose (`UserSession.sub` is
// a primary key, so their logins supersede the `storageState` token and the logout deletes it)
// — and they were the only specs without `test.use({ video: "on" })`. The suite passed only
// because the video group happened to run first. This file, with no `use` at all and sorting
// first alphabetically, flipped which group Playwright started with.
//
// The fix at the time was to declare `video: "on"` here, which put the file back in its
// neighbours' group. That restored the order and left the trap armed for the next person, who
// would have had no reason to suspect a video setting decided whether the auth tests ran
// first — so it was filed rather than pretended away.
//
// It is now CLOSED (BACKLOG-0020): the session-destroying specs have their own Playwright
// project, ordered last by `dependencies`, and `app/lib/e2e-session-guard.test.ts` fails in the
// unit gate if a new spec signs in without being declared. A `use` option can no longer decide
// the run order. The line below is now just the screencast (BP-5).
test.use({ video: "on" });

// The library is global so any slug shows it. The GALLERIES pane is per-page, though, and
// this file originally pointed at `about` on the belief that "the seed binds galleries to
// it" — true of a warm ClientTest (`tools/clienttest/seed.sh`) and of nothing else. A cold
// scaffold binds no gallery to `about`, so the Galleries test failed its own precondition
// the first time it ran on CI. It now uses a page the fixture setup provisions WITH a
// gallery, so the precondition is provided rather than borrowed (PQ-7; see
// `fixtures.setup.ts`, "provision the BACKLOG-0018 media-library page").
const SLUG = process.env.E2E_IMAGES_SLUG ?? "e2e-media-library";

// v0.9.83 item 4 (2026-09-20): the Images tab is TWO SECONDARY ROUTE TABS again — Galleries
// FIRST at /media, Images at /media/images — one pane each, under a sticky bar. The seam/band
// layout this spec used to open by clicking the stitched spine is gone; each view is simply
// navigated to. `.tlr-media-tabs[data-view]` is the pane that gets scanned.
const mediaPane = (page: Page) => page.locator(".tlr-media-tabs");

async function gotoMedia(page: Page, view: "images" | "galleries" = "images") {
  await page.goto(`/workbench/${SLUG}/media${view === "images" ? "/images" : ""}`);
  // Wait on the pane's own heading, not a network idle — it is what gets scanned, and an
  // empty-region scan is the false green this suite's `runAxe` guard now refuses.
  await expect(
    page.getByRole("heading", { name: view === "images" ? /^images$/i : /^galleries$/i }),
  ).toBeVisible();
  await expect(page.locator(`.tlr-media-tabs[data-view="${view}"]`)).toBeVisible();
}

test.describe("a11y — the media library", () => {
  test.beforeEach(async ({ page }) => {
    test.setTimeout(90000);
    await page.goto("/");
    await page.evaluate(() => window.sessionStorage.clear());
  });

  test("the Images pane has no serious WCAG 2.1 AA violation", async ({
    page,
  }) => {
    await gotoMedia(page);

    // The deleted scan carried an `.exclude(".tlr-admin-image-snippet")` for the
    // copy-paste snippet <pre> — a known-serious `scrollable-region-focusable` failure
    // (overflow-x with no keyboard access) recorded as "tracked as its own follow-up".
    // It was never tracked: the only note of it was in the file that got deleted.
    //
    // Checked rather than assumed, because "the exclusion is no longer needed" and "the
    // defect is fixed" are different claims: the element is **gone from the product** —
    // no component renders that class — so the violation went with it. It was removed by
    // a later restructure, not repaired. Its stylesheet block survives, orphaned, at
    // `app/app.scss:2872`; reported with this branch rather than swept up in an a11y
    // change. No exclusion here: this scans the whole pane.
    await expectNoSeriousA11yViolations(page, '.tlr-media-tabs[data-view="images"]');
  });

  test("the Galleries pane has no serious WCAG 2.1 AA violation", async ({
    page,
  }) => {
    // The Galleries VIEW is its own route now (v0.9.83 item 4) — no band to open. (Until
    // 2026-09-20 Galleries was a stitched band closed to a 60px spine, opened by clicking it,
    // and this test's whole story was opening it by the property that means open — the band
    // body's `inert` going away. That trap and its numbers live in git history.)
    await gotoMedia(page, "galleries");
    const pane = mediaPane(page);

    // WHAT THIS SCANS (BACKLOG-0154, superseding the 0119 note that used to sit here).
    //
    // The pane is the site's gallery EDITOR again — `SiteGalleriesForm` (BACKLOG-0136, one
    // registry per kind, authored from wherever the author already is), not the read-only
    // `BindingReference` catalogue 0119 found and whose "Manage galleries on the Site tab"
    // link this test waited for until 0136 removed it. So the item editor 0119 said "is NOT
    // covered anywhere" is covered here after all: the pane is scanned as the editor, and
    // then ONE image's editor is opened and scanned too — the fields carrying most of the
    // labelling and contrast risk.
    await expect(pane.getByRole("button", { name: "+Gallery" })).toBeVisible();
    await expectNoSeriousA11yViolations(page, '.tlr-media-tabs[data-view="galleries"]');

    // Each gallery is a collapsed GallerySummary head — the `button[aria-expanded]` the
    // pre-0119 spec waited for is back with the editor. Expand the first, then open a tile.
    const head = pane.locator("button[aria-expanded]").first();
    await expect(head, "the fixture binds at least one gallery site-wide").toBeVisible();
    if ((await head.getAttribute("aria-expanded")) !== "true") await head.click();
    const tile = pane.locator("button[data-media-tile]").first();
    await expect(tile, "the fixture binds a gallery with at least one image").toBeVisible();
    // BACKLOG-0158 — the tile's name states the ACTION ("Edit image: <alt>" / "Edit image,
    // alt needed"), and this gallery's "+Images" is named by its target so it is never the
    // library's own "+Images" (a different control on the Images view).
    await expect(tile).toHaveAccessibleName(/^Edit image/);
    await expect(pane.getByRole("button", { name: /^Add images to / }).first()).toBeVisible();
    await tile.click();
    const editor = page.getByRole("dialog", { name: "Gallery image" });
    await expect(editor).toBeVisible();
    await expectNoSeriousA11yViolations(page, "dialog[open]");
  });

  test("the open upload drawer has no serious WCAG 2.1 AA violation", async ({
    page,
  }) => {
    await gotoMedia(page);
    await mediaPane(page)
      // BACKLOG-0158 — the library's own add control, named by its target.
      .getByRole("button", { name: "Add images to library" })
      .click();

    const drawer = page.locator("dialog[open]");
    await expect(drawer).toBeVisible();

    // Scanned as its own surface rather than folded into the pane scan: an overlay
    // traps focus and brings its own contrast and labelling, and it is the state an
    // author is in at the moment they are actually doing something.
    await expectNoSeriousA11yViolations(page, "dialog[open]");

    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
  });
});
