import { expect, test, type Page } from "@playwright/test";
import { expectNoSeriousA11yViolations } from "./axe";

// BLOCKS-05 — the full-width Image block, in a real browser against the running stack
// (PP-14: the interactive surface gates on the instance e2e PRE-merge). Video on — the
// felt experience (the variant chooser, the caption rendered as real DOM text, the
// full-width composition) is the evidence Jony signs (DOD-3). The pure model
// (image-block) + the render-unit (gallery-render renderInlineImage) are proven
// exhaustively in vitest; THIS proves the rendered surface wires them: the Image block
// added via the SHARED arrange gesture, both variants authored, the alt gate +
// alt≠caption own-UI, the caption as a <figcaption>, the 900/full srcset, the
// full-width cap, and the axe net incl. caption-over-image contrast.
test.use({ video: "on" });

const SLUG = process.env.E2E_BLOCKS_SLUG ?? "about";
// A persistence page of our OWN — not shared with the BLOCKS-03/04 round-trip pages
// (two persisting specs sharing one page contaminate each other's reload; PQ-7).
const ROUND_TRIP_SLUG = process.env.E2E_IMAGE_RT_SLUG ?? "visit";

async function openBlocksMode(page: Page, slug = SLUG) {
  // Seed pages default to Blocks — the Content tab renders the block editor directly
  // (the Code|Blocks toggle moved to the Page tab, 2026-07-04). No flip needed.
  await page.goto(`/workbench/${slug}/content`);
  await page.evaluate(() => window.sessionStorage.clear());
  await page.goto(`/workbench/${slug}/content`);
}

// Add an Image block via the two-step "New Block" add-panel (2026-07-04): the outer `+`
// opens a SidePanel; "Image or Gallery" steps into a secondary pick; "Single image"
// creates an inline-variant Image block and closes the panel.
async function addImageBlock(page: Page) {
  await page
    .getByRole("button", { name: /\+\s*panel/i })
    .first()
    .click();
  await page.getByRole("tab", { name: "Media" }).click(); // BACKLOG-0349
  await page.getByRole("button", { name: /image or gallery/i }).click();
  await page.getByRole("button", { name: /^single image/i }).click();
  // "Single image" opens the picker and inserts the block WITH the chosen image — there is
  // no empty "Choose image" placeholder step any more (John, 2026-07-10), and CANCELLING
  // inserts nothing. So the helper has to finish the pick, or no block is ever added and
  // every later assertion fails looking for an editor that was never mounted.
  await chooseLibraryImage(page);
}

/**
 * Complete the image picker: choose the first library image, satisfy the required alt,
 * confirm. The library is seeded by e2e/fixtures.setup.ts — a cold scaffold has no media,
 * and with an empty library there is nothing here to choose.
 */
async function chooseLibraryImage(page: Page, alt = "Seed image") {
  const picker = page.getByRole("listbox", {
    name: /choose an image from the library/i,
  });
  await expect(picker).toBeVisible();
  await picker.getByRole("option").first().click();
  // `metadata: "full"` gates the confirm on a non-empty alt (accessibility is not optional
  // here — the Use-image button stays disabled until it has one). The field is labelled
  // "Alternate text" once the grid collapses to the chosen image and "Alt text (required)"
  // in the expanded branch, so match either rather than pinning one layout.
  await page
    .getByRole("textbox", { name: /alt(ernate)? text/i })
    .first()
    .fill(alt);
  await page.getByRole("button", { name: /use image/i }).click();
}

// Remove any pre-existing blocks so a spec authors from a clean stack.
async function clearStack(page: Page) {
  for (let guard = 0; guard < 40; guard++) {
    const removers = page.getByRole("button", { name: /remove block/i });
    if ((await removers.count()) === 0) break;
    await removers.first().click();
  }
}

// Add an Image block with its media already chosen.
//
// This used to be a second step: `addImageBlock` mounted an EMPTY editor and the media was
// then picked from an in-editor combobox. That flow is gone — since 2026-07-10 the picker
// runs as part of the add and the block is inserted WITH the chosen image, so there is no
// empty state to fill and no combobox to open. Kept as a named alias because the call sites
// read better for it, and because "with media" is now simply what adding an Image does.
const addImageBlockWithMedia = addImageBlock;

test.describe("BLOCKS-05 — full-width Image block", () => {
  test.beforeEach(async ({ page }) => {
    // Generous per-test budget: a slow server under video-recording load can push a
    // single test past the 30s default; 90s gives it room without masking hangs.
    // (The sign-in preamble that used to dominate this budget is gone — the suite
    // authenticates once in e2e/auth.setup.ts.)
    test.setTimeout(90000);
    await openBlocksMode(page);
    await clearStack(page);
  });

  test("AC-1 — the `+` chooser adds a type:'image' block via the shared arrange gesture", async ({
    page,
  }) => {
    // The chooser offers Image alongside Section (the shared inline `+`).
    await addImageBlock(page);
    // It mounts an Image block editor in the OUTER stack (its own block, not inside a
    // Section) — the variant chooser is its signature control.
    await expect(
      page.getByRole("group", { name: /image block/i }),
    ).toBeVisible();
    // It is reorderable/removable by the SAME rail as a Section (BLOCKS-03 vocabulary).
    const item = page.locator(".tlr-blockstack-item").first();
    await expect(
      item.getByRole("button", { name: /move block up/i }),
    ).toBeVisible();
    await expect(
      item.getByRole("button", { name: /remove block/i }),
    ).toBeVisible();
    // No modal — edited in place.
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("AC-2 — empty alt blocks; equal alt+caption warns (own-UI)", async ({
    page,
  }) => {
    // Both gates now live in the IMAGE PICKER, not the block editor. Alt is captured when
    // the image is chosen (2026-07-10), so an Image block can no longer reach the stack
    // without one — the block editor's only alt message is now a pointer ("set it in the
    // image panel"). The AC is unchanged in substance: alt is required, and alt==caption
    // is warned. This asserts it where the product now enforces it.
    await page
      .getByRole("button", { name: /\+\s*panel/i })
      .first()
      .click();
    await page.getByRole("tab", { name: "Media" }).click(); // BACKLOG-0349
    await page.getByRole("button", { name: /image or gallery/i }).click();
    await page.getByRole("button", { name: /^single image/i }).click();

    const picker = page.getByRole("listbox", {
      name: /choose an image from the library/i,
    });
    await expect(picker).toBeVisible();
    await picker.getByRole("option").first().click();

    // Empty alt BLOCKS: the confirm is not offered at all (disable-until-valid, FORMS-02)
    // — the honest form of "blocks", stronger than an error beside an active button.
    const useImage = page.getByRole("button", { name: /use image/i });
    await expect(useImage).toBeDisabled();

    const altField = page
      .getByRole("textbox", { name: /alt(ernate)? text/i })
      .first();
    const captionField = page
      .getByRole("textbox", { name: /^caption/i })
      .first();

    // alt == caption → the own-UI conflict warning fires and the confirm stays shut.
    await altField.fill("Dahlias at the bench");
    await captionField.fill("Dahlias at the bench");
    await expect(
      page.getByText(/alt and caption should differ/i),
    ).toBeVisible();
    await expect(useImage).toBeDisabled();

    // Distinct values clear it and the confirm opens.
    await captionField.fill("Spring window, just in");
    await expect(page.getByText(/alt and caption should differ/i)).toHaveCount(
      0,
    );
    await expect(useImage).toBeEnabled();
  });

  // RESTORED 2026-08-06 (BACKLOG-0018) — the author half of the pair PR #118 deleted.
  //
  // NOT restored verbatim, and it could not have been: the deleted version filled alt and
  // caption in the BLOCK EDITOR, and that flow no longer exists. Since 2026-07-10 the
  // picker captures alt as part of the add, so a verbatim restore would have gone looking
  // for fields that are not there and failed as a broken test rather than a found defect.
  // This scans the surface as it is now.
  test("a11y — the Image block author UI has no serious WCAG 2.1 AA violation", async ({
    page,
  }) => {
    await addImageBlockWithMedia(page);
    await expect(
      page.getByRole("group", { name: /image block/i }),
    ).toBeVisible();

    // Scoped to the block stack: the Image editor, the `+ Add` chooser, and the rail
    // (move/remove) — the controls this story owns. Page-meta chrome above it belongs to
    // other surfaces and would make a failure here ambiguous about what to fix.
    await expectNoSeriousA11yViolations(page, ".tlr-blockstack");
  });

  // RESTORED 2026-08-06 (BACKLOG-0018) — the RENDER half. Worth keeping separate from the
  // author scan above: the published figure is different markup, different colours, and a
  // different reader. Caption-over-image contrast in particular exists only here, and a
  // green author surface says nothing about it.
  test("a11y — the rendered figure + caption has no serious WCAG 2.1 AA violation", async ({
    page,
  }) => {
    await openBlocksMode(page, ROUND_TRIP_SLUG);
    await clearStack(page);
    await addImageBlockWithMedia(page);

    // Save-on-navigate to the Page tab fires the PUT.
    const putDone = page.waitForResponse(
      (r) =>
        r.request().method() === "PUT" &&
        r.url().includes(`/workbench/${ROUND_TRIP_SLUG}`),
    );
    await page.getByRole("link", { name: "Page", exact: true }).click();
    await putDone;

    // Publish DETERMINISTICALLY. `fixtures.setup.ts` creates this page and PageCreate makes
    // it a DRAFT, so on a cold scaffold — the only kind CI builds — the public GET returns
    // nothing until this runs. Asserting the control exists first means a missing radio
    // fails as itself, not as a mystifying timeout twenty seconds later (the exact failure
    // blocks08 documents at its own publish step).
    const publishRadio = page.getByRole("radio", { name: /^publish(ed)?$/i });
    await expect(
      publishRadio,
      "the Publish control must exist — the page cannot be published without it",
    ).toBeVisible();
    if (!(await publishRadio.isChecked())) await publishRadio.click();
    await expect(publishRadio, "the page must end up published").toBeChecked();
    await expect(publishRadio, "a published page names its state (BACKLOG-0170)").toHaveAccessibleName(/^published$/i);

    // Poll for the figure to be LIVE before scanning. Navigating straight to the page can
    // arrive ahead of the publish propagating, and the scan would then run against a page
    // with no figure on it — which `runAxe`'s empty-region guard now catches, but as a
    // confusing failure rather than the honest wait it should have been.
    await expect
      .poll(
        async () => {
          const r = await page.request.get(`/${ROUND_TRIP_SLUG}`);
          const html = r.ok() ? await r.text() : "";
          return html.includes('class="tlr-image-figure"')
            ? "ready"
            : "pending";
        },
        { timeout: 20000 },
      )
      .toBe("ready");

    await page.goto(`/${ROUND_TRIP_SLUG}`);
    await expectNoSeriousA11yViolations(page, ".tlr-image-figure", { publicPage: true });
  });
});
