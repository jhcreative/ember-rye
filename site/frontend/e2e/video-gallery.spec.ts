/**
 * THE VIDEO GALLERY (BACKLOG-0393, ADR-0112 revision 2) — a strip of YouTube films on the shared
 * slider rail, one aspect per gallery, each frame ADR-0112's facade, a press opening the film in
 * the house lightbox. Each describe pins one acceptance row as John ruled it (the story's Rulings):
 *
 *   AC-1 rest     — no iframe and no YouTube byte at rest; with covers, no third party at all
 *   AC-2 rail     — the shared rail's arrows, hidden at the ends, a press moves one whole frame;
 *                   the play buttons are keyboard-reachable; no JS: a scrollable strip, no arrows
 *   AC-3 aspect   — 16:9 and 9:16 frames within 1px; 9:16 ≤ 40vh, 16:9 ≤ 30vh, with Jony's
 *                   minimums (288px / 216px) and the column winning on a phone (86%)
 *   AC-4 Shorts   — a Shorts link stores as the id and plays from youtube-nocookie with ADR-0035's
 *                   sandbox and allow
 *   AC-5 lightbox — one at a time; Escape, ✕ and the backdrop close it, stop the film (no iframe
 *                   left) and return focus to its slide; the page doesn't scroll behind it
 *   AC-6 editor   — cover-first since BACKLOG-0432: the block is its title row (+ Film, Settings)
 *                   and its cover tiles; a tile opens the Film panel, Settings the Gallery panel;
 *                   add, reorder (Move and drag), remove, aspect, a cover for all and per film,
 *                   autosave, reload, at 1440×900, 1280×720 and 390×844, axe on both panels;
 *                   the link field shows a whole Shorts URL
 *   0396 AEO      — each film's Description and Upload date (today's, for a new film); films stored
 *                   before 1.1.1 save untouched (flagged); a changed one is dated and holds the save,
 *                   named, until described; VideoObject JSON-LD only for a film that has both
 *   0433 grid     — a grid of 16:9 three across (one on a phone), 9:16 four (two), no rail, the
 *                   lightbox from every frame, axe; Layout in the Gallery panel stores "grid"
 *   AC-7 caps     — the editor stops at 12 films and at the fourth gallery (the backend's half is
 *                   tests/test_video_gallery.py)
 *   AC-8 form     — the player's form inherited, axe clean at rest and with the lightbox open,
 *                   and Jony's screens (both aspects × 1440/1280/390 × rest/lightbox)
 *
 * This file is the desktop engine; video-gallery-phone.spec.ts runs the checks a phone can answer
 * on the phone projects. The harness, the DEMO-series fixtures (placeholder ids, marked) and the
 * checks themselves are video-gallery-shared.ts. Hermetic (PQ-7): its own pages and uploads.
 */
import { expect, test, type Locator, type Page } from "@playwright/test";

import { expectNoSeriousA11yViolations } from "./axe";

import {
  DESKTOP,
  PHONE,
  TALL,
  TALL_BARE,
  TALL_COVERED,
  WIDE,
  WIDE_BARE,
  WIDE_COVERED,
  WIDE_GRID,
  TALL_GRID,
  checkArrowPlacement,
  checkAspect,
  checkGrid,
  checkAxe,
  checkCloseAndNext,
  checkForm,
  checkLightbox,
  checkRail,
  checkRest,
  checkNameWithoutCaption,
  GONE,
  putPage,
  SEARCH_PAGE,
  seedGalleryPages,
  seedSearchPages,
  visitor,
  WATCH_TARGET,
} from "./video-gallery-shared";

const EDIT = "e2e-vg-edit";
const FULL_PAGE = "e2e-vg-four";
const LD_PAGE = "e2e-vg-jsonld";
// 0396: a film the editor will save has both answer-engine fields.
const TOLD = { description: "A film from the DEMO series.", upload_date: "2026-10-16" };
const toasts = (page: Page) => page.getByRole("region", { name: "Notifications" });

test.beforeAll(async ({ request }) => {
  test.setTimeout(120_000);
  await seedGalleryPages(request);
});

test.describe("AC-1 rest — a facade until the visitor asks", () => {
  for (const [slug, expectThird] of [
    [WIDE_COVERED, "none"],
    [TALL_COVERED, "none"],
    [TALL_BARE, "none"], // the black stage: a 9:16 strip with no covers reaches no third party
    [WIDE_BARE, "posters"],
  ] as const) {
    test(`${slug}: no iframe; third-party requests: ${expectThird}`, async ({ browser }) => {
      const v = await visitor(browser, DESKTOP);
      await checkRest(v, slug, expectThird);
      await v.close();
    });
  }
});

test.describe("AC-2 rail — the one slider rail", () => {
  for (const vp of [DESKTOP, PHONE]) {
    test(`at ${vp.width}: arrows hidden at the ends, a press moves one whole frame`, async ({ browser }) => {
      const v = await visitor(browser, vp);
      await checkRail(v);
      await v.close();
    });
  }

  test("every film's play button is keyboard-reachable, and focus brings it into view", async ({ browser }) => {
    const v = await visitor(browser, DESKTOP);
    await v.page.goto(`/${WIDE_COVERED}`);
    const last = v.page.getByRole("button", { name: `Play video: ${WIDE[WIDE.length - 1][1]}` });
    for (let i = 0; i < 60 && !(await last.evaluate((el) => el === document.activeElement)); i++) {
      await v.page.keyboard.press("Tab");
    }
    await expect(last).toBeFocused();
    await expect(last).toBeInViewport();
    await v.close();
  });

  // BACKLOG-0495 (replacing 0446 AC-3): at the frames' vertical centre, both aspects. Five 9:16 films fit a 1280 or 1440 column, so that rail
  // has no arrows there (as on the RSB home page); it is checked where it overflows.
  const NARROW = { width: 900, height: 720 };
  const placements = [
    ...[{ width: 1440, height: 900 }, DESKTOP, PHONE].map((vp) => [vp, WIDE_COVERED] as const),
    ...[NARROW, PHONE].flatMap((vp) => [[vp, TALL_COVERED] as const, [vp, TALL_BARE] as const]),
  ];
  for (const [vp, slug] of placements) {
    test(`at ${vp.width}×${vp.height}: ${slug}'s arrows sit at the frames' vertical centre`, async ({ browser }) => {
      const v = await visitor(browser, vp);
      await checkArrowPlacement(v, slug);
      await v.close();
    });
  }

  test("no JS: a scrollable strip and no dead arrows", async ({ browser }) => {
    const v = await visitor(browser, DESKTOP, { javaScriptEnabled: false });
    await v.page.goto(`/${WIDE_COVERED}`);
    await expect(v.page.locator(".tlr-video-gallery .tlr-slider-arrow")).toHaveCount(2);
    await expect(v.page.locator(".tlr-video-gallery .tlr-slider-arrow--prev")).toBeHidden();
    await expect(v.page.locator(".tlr-video-gallery .tlr-slider-arrow--next")).toBeHidden();
    const first = v.page.locator(".tlr-video-gallery-item").first();
    const before = (await first.boundingBox())!.x;
    await v.page.locator(".tlr-video-gallery-track").hover();
    await v.page.mouse.wheel(600, 0);
    await expect.poll(async () => (await first.boundingBox())!.x).toBeLessThan(before - 100);
    await v.close();
  });
});

const VIEWPORTS = [{ width: 1440, height: 900 }, DESKTOP, PHONE] as const;

test.describe("AC-3 aspect — one shape per gallery, sized by height", () => {
  for (const vp of VIEWPORTS) {
    for (const [slug, aspect] of [
      [WIDE_COVERED, "16:9"],
      [WIDE_BARE, "16:9"],
      [TALL_COVERED, "9:16"],
      [TALL_BARE, "9:16"],
    ] as const) {
      test(`${vp.width}×${vp.height} ${slug}: every frame ${aspect} within 1px, at its cap or minimum`, async ({
        browser,
      }) => {
        const v = await visitor(browser, vp);
        await checkAspect(v, slug, aspect, vp.height);
        await v.close();
      });
    }
  }
});

test.describe("BACKLOG-0433 grid — the films in a grid, like the image gallery", () => {
  for (const vp of VIEWPORTS) {
    const phone = vp.width < 640;
    for (const [slug, aspect, cols] of [
      [WIDE_GRID, "16:9", phone ? 1 : 3],
      [TALL_GRID, "9:16", phone ? 2 : 4],
    ] as const) {
      test(`${vp.width}×${vp.height} ${aspect}: ${cols} across, no rail, every film opens the lightbox`, async ({
        browser,
      }) => {
        const v = await visitor(browser, vp);
        await checkGrid(v, slug, aspect, cols);
        await v.close();
      });
    }
  }

  test("a grid has no serious axe violations at rest and with the lightbox open", async ({ browser }) => {
    const v = await visitor(browser, DESKTOP);
    await checkAxe(v, WIDE_GRID);
    await v.close();
  });

  test("Layout in the Gallery panel: Grid stores 'grid' and the tiles follow; Slides stores no key", async ({ page }) => {
    await putPage(page.request, EDIT, [
      { type: "video_gallery", aspect: "16:9", items: [{ youtube_id: WIDE[0][0], ...TOLD }] },
    ]);
    await page.goto(`/workbench/${EDIT}/content`);
    const editor = page.getByRole("group", { name: "Video gallery" });
    const stored = async () =>
      ((await (await page.request.get(`/api/pages/${EDIT}?preview=1`)).json()).blocks as Array<{ layout?: string }>)[0];
    const leave = async () => {
      const put = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes(`/workbench/${EDIT}`));
      await page.getByRole("link", { name: "Page", exact: true }).click();
      expect((await put).ok()).toBe(true);
    };

    await editor.getByRole("button", { name: "Settings" }).click();
    const settings = page.getByRole("dialog", { name: "Gallery" });
    await settings.getByRole("radio", { name: "Grid" }).click();
    await page.keyboard.press("Escape");
    await leave();
    expect((await stored()).layout).toBe("grid");

    await page.goto(`/workbench/${EDIT}/content`);
    await expect(settings.getByRole("radio", { name: "Grid" })).toBeHidden(); // closed until asked
    await editor.getByRole("button", { name: "Settings" }).click();
    await expect(settings.getByRole("radio", { name: "Grid" })).toBeChecked();
    await settings.getByRole("radio", { name: "Slides" }).click();
    await page.keyboard.press("Escape");
    await leave();
    expect("layout" in (await stored())).toBe(false); // T-1: the rail is no key at all
  });
});

test.describe("AC-5 lightbox — one press, one film, enlarged", () => {
  for (const [slug, set, aspect] of [
    [WIDE_COVERED, WIDE, "16:9"],
    [TALL_COVERED, TALL, "9:16"],
  ] as const) {
    test(`${aspect}: plays in the house lightbox; Escape stops it and returns focus`, async ({ browser }) => {
      const v = await visitor(browser, DESKTOP);
      await checkLightbox(v, slug, set, aspect, "wheel");
      await v.close();
    });
  }

  test("✕ closes the same way, and the next film replaces the last — never two", async ({ browser }) => {
    const v = await visitor(browser, DESKTOP);
    await checkCloseAndNext(v);
    await v.close();
  });

  test("the backdrop closes it too", async ({ browser }) => {
    const v = await visitor(browser, DESKTOP);
    await v.page.goto(`/${TALL_COVERED}`);
    await v.page.getByRole("button", { name: `Play video: ${TALL[0][1]}` }).click();
    await expect(v.page.locator("iframe")).toHaveCount(1);
    await v.page.mouse.click(40, 360); // left of the 9:16 stage: the black around the film
    await expect(v.page.locator("dialog.tlr-video-lightbox")).toBeHidden();
    await expect(v.page.locator("iframe")).toHaveCount(0);
    await v.close();
  });
});

test.describe("AC-6 editor — cover-first, every setting in a side panel (BACKLOG-0432)", () => {
  test.beforeEach(() => {
    test.setTimeout(120_000);
  });

  async function pickFirstLibraryImage(page: Page) {
    const picker = page.getByRole("listbox", { name: /choose an image from the library/i });
    await expect(picker).toBeVisible();
    await picker.getByRole("option").first().click();
    const use = page.getByRole("button", { name: /use image/i });
    if (await use.isVisible()) await use.click();
    await expect(picker).toBeHidden();
  }

  const tileNames = (editor: Locator) =>
    editor
      .getByRole("list", { name: "Films" })
      .getByRole("button")
      .evaluateAll((els) => els.map((el) => el.getAttribute("aria-label")));

  async function closePanel(page: Page, panel: Locator) {
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
  }

  for (const vp of VIEWPORTS) {
    test(`${vp.width}×${vp.height}: + Film, the Film panel, Settings, reorder, remove → autosave → reload`, async ({
      page,
    }) => {
      await page.setViewportSize(vp);
      await putPage(page.request, EDIT, []);
      const content = `/workbench/${EDIT}/content`;
      await page.goto(content);

      // Found where an author looks for it: under Video (PQ-27 — the root list did not grow).
      await page.getByRole("button", { name: /\+\s*panel/i }).first().click();
      await page.getByRole("tab", { name: "Media" }).click(); // BACKLOG-0349
      await page.getByRole("button", { name: /^video or gallery/i }).click();
      await page.getByRole("button", { name: /^video gallery/i }).click();
      const editor = page.getByRole("group", { name: "Video gallery" });
      await expect(editor).toBeVisible();

      // AC-1: the block is its composition. No field stacks under it; + Film and Settings ride
      // the title row; the new gallery's one empty film is a tile flagged like "Alt needed".
      await expect(editor.getByRole("textbox")).toHaveCount(0);
      await expect(editor.getByRole("button", { name: "+ Film" })).toBeVisible();
      await expect(editor.getByRole("button", { name: "Settings" })).toBeVisible();
      const first = editor.getByRole("button", { name: "Edit film 1" });
      await expect(first).toContainText("Link needed");

      // AC-2: a tile opens its Film panel; the link, the title and the caption are full width.
      await first.click();
      const film = page.getByRole("dialog", { name: "Film" });
      await expect(film).toBeVisible();
      const shorts = "https://www.youtube.com/shorts/TLR-SHRT-01";
      const link = film.getByRole("textbox", { name: "YouTube link" });
      await link.fill(shorts);
      await film.getByRole("textbox", { name: "Title", exact: true }).fill("Tailor Publishing");
      // 0396: the date is today's already; the description is the author's to write.
      await expect(film.getByLabel("Upload date")).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);
      await expect(editor.getByRole("button", { name: "Edit film: Tailor Publishing" })).toContainText(
        "Description needed",
      );
      await film.getByRole("textbox", { name: "Description" }).fill("How a page goes from draft to live.");
      // 0379's rule: the whole pasted URL reads back in its field. On a 390 phone the field holds
      // it whole and scrolls, which is all a phone-width panel can honestly promise.
      await expect(link).toHaveValue(shorts);
      if (vp.width >= 790) {
        expect(await link.evaluate((el: HTMLInputElement) => el.scrollWidth <= el.clientWidth)).toBe(true);
      }
      await expect(editor.getByRole("button", { name: "Edit film: Tailor Publishing" })).not.toContainText(
        "Link needed",
      );
      await expectNoSeriousA11yViolations(page, "dialog[open]");
      await closePanel(page, film);

      // AC-4: + Film adds an empty film and opens its panel at once, the link focused.
      for (const [url, title] of [
        ["https://youtu.be/TLR-SHRT-02", "Tailor Editing"],
        ["TLR-SHRT-4_", "Tailor Integrations"],
      ]) {
        await editor.getByRole("button", { name: "+ Film" }).click();
        await expect(film).toBeVisible();
        await expect(film.getByRole("textbox", { name: "YouTube link" })).toBeFocused();
        await page.keyboard.insertText(url);
        await film.getByRole("textbox", { name: "Title", exact: true }).fill(title);
        await film.getByRole("textbox", { name: "Description" }).fill(`${title}, start to finish.`);
        await closePanel(page, film);
      }
      expect(await tileNames(editor)).toEqual([
        "Edit film: Tailor Publishing",
        "Edit film: Tailor Editing",
        "Edit film: Tailor Integrations",
      ]);

      // Reorder from the panel's pinned row (the keyboard's way, PQ-10): Integrations up one.
      await editor.getByRole("button", { name: "Edit film: Tailor Integrations" }).click();
      await film.getByRole("button", { name: "Move up" }).click();
      await expect(film.getByRole("status")).toHaveText("Position 2 of 3.");
      await closePanel(page, film);
      expect(await tileNames(editor)).toEqual([
        "Edit film: Tailor Publishing",
        "Edit film: Tailor Integrations",
        "Edit film: Tailor Editing",
      ]);

      // And by hand, where there is a mouse: Editing dragged to the front, then back to the end.
      if (vp.width >= 790) {
        const tiles = editor.getByRole("list", { name: "Films" });
        const box = async (name: string) => (await tiles.getByRole("button", { name }).boundingBox())!;
        const from = await box("Edit film: Tailor Editing");
        const to = await box("Edit film: Tailor Publishing");
        await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
        await page.mouse.down();
        await page.mouse.move(to.x + 4, to.y + to.height / 2, { steps: 12 });
        await page.mouse.up();
        expect((await tileNames(editor))[0]).toBe("Edit film: Tailor Editing");
        await expect(page.getByRole("status").filter({ hasText: "Moved Tailor Editing to position 1 of 3." })).toHaveCount(
          1,
        );
        await expect(film).toBeHidden(); // a drop is not a click
        await editor.getByRole("button", { name: "Edit film: Tailor Editing" }).click();
        await film.getByRole("button", { name: "Move down" }).click();
        await film.getByRole("button", { name: "Move down" }).click();
        await closePanel(page, film);
      }

      // Remove Editing from its own panel.
      await editor.getByRole("button", { name: "Edit film: Tailor Editing" }).click();
      await film.getByRole("button", { name: "Remove Tailor Editing" }).click();
      await expect(film).toBeHidden();
      expect(await tileNames(editor)).toEqual(["Edit film: Tailor Publishing", "Edit film: Tailor Integrations"]);

      // AC-3: Settings → the Gallery panel — the aspect and a cover for every film.
      await editor.getByRole("button", { name: "Settings" }).click();
      const settings = page.getByRole("dialog", { name: "Gallery" });
      await expect(settings).toBeVisible();
      await settings.getByRole("radio", { name: "9:16 (Shorts)" }).click();
      await settings.getByRole("button", { name: "Add a cover" }).click();
      await pickFirstLibraryImage(page);
      await expect(settings.getByRole("button", { name: "Change cover" })).toBeVisible();
      await expectNoSeriousA11yViolations(page, "dialog[open]");
      await closePanel(page, settings);
      await expect(editor.getByRole("list", { name: "Films" })).toHaveAttribute("data-aspect", "9:16");

      // A film's own cover, from its panel.
      await editor.getByRole("button", { name: "Edit film: Tailor Publishing" }).click();
      await film.getByRole("button", { name: "Add a cover" }).click();
      await pickFirstLibraryImage(page);
      await expect(film.getByRole("button", { name: "Change cover" })).toBeVisible();
      await expect(film.getByRole("button", { name: "Clear cover" })).toBeVisible();
      await closePanel(page, film);

      // Autosave on leaving the tab (the editor's save-on-leave), then read what was stored.
      const put = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes(`/workbench/${EDIT}`));
      await page.getByRole("link", { name: "Page", exact: true }).click();
      expect((await put).ok()).toBe(true);
      const stored = await (await page.request.get(`/api/pages/${EDIT}?preview=1`)).json();
      const g = (stored.blocks as Array<Record<string, unknown>>).find((b) => b.type === "video_gallery") as {
        aspect: string;
        cover_media_id: string | null;
        items: Array<{
          youtube_id: string;
          title: string;
          cover_media_id: string | null;
          description: string;
          upload_date: string;
        }>;
      };
      expect(g.aspect).toBe("9:16");
      expect(g.items.map((f) => f.youtube_id)).toEqual(["TLR-SHRT-01", "TLR-SHRT-4_"]); // AC-4: the id, not the URL
      expect(g.items.map((f) => f.title)).toEqual(["Tailor Publishing", "Tailor Integrations"]);
      expect(g.cover_media_id).toBeTruthy();
      expect(g.items[0].cover_media_id).toBeTruthy();
      expect(g.items[1].cover_media_id ?? null).toBeNull();
      expect(g.items.map((f) => f.description)).toEqual([
        "How a page goes from draft to live.",
        "Tailor Integrations, start to finish.",
      ]);
      for (const f of g.items) expect(f.upload_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);

      // Reload: the block shows what was stored, and the panel reads it back.
      await page.goto(content);
      const again = page.getByRole("group", { name: "Video gallery" });
      await expect(again.getByRole("list", { name: "Films" })).toHaveAttribute("data-aspect", "9:16");
      await expect(again.getByRole("list", { name: "Films" }).getByRole("listitem")).toHaveCount(2);
      await again.getByRole("button", { name: "Edit film: Tailor Publishing" }).click();
      await expect(page.getByRole("dialog", { name: "Film" }).getByRole("textbox", { name: "YouTube link" })).toHaveValue(
        "TLR-SHRT-01",
      );
    });
  }

  // 0393 cold review V-1 (PQ-21): the PUT carries every block on the page, so one over-long
  // caption used to 422 every save until the author found it. A pasted YouTube description runs
  // past 300 characters; the field stops at the bound, says so, and the autosave stores it.
  test("V-1: a 400-character caption pasted into a film stops at 300; the autosave doesn't 422", async ({ page }) => {
    await putPage(page.request, EDIT, [
      { type: "video_gallery", aspect: "9:16", items: [{ youtube_id: TALL[0][0], title: TALL[0][1] }] },
    ]);
    await page.goto(`/workbench/${EDIT}/content`);
    await page
      .getByRole("group", { name: "Video gallery" })
      .getByRole("button", { name: `Edit film: ${TALL[0][1]}` })
      .click();
    const film = page.getByRole("dialog", { name: "Film" });
    const description = "A whole YouTube description, pasted as the caption. ".repeat(8).slice(0, 400);
    const caption = film.getByRole("textbox", { name: "Caption" });
    await caption.focus();
    await page.keyboard.insertText(description); // a paste: one insertion, as the clipboard does it
    await expect(caption).toHaveValue(description.slice(0, 300));
    await expect(film.getByText("A caption holds 300 characters.")).toBeVisible();
    // The edit dated this film stored before 1.1.1, so it is described before it saves (0396).
    await film.getByRole("textbox", { name: "Description" }).fill("The publishing film, in Shorts.");
    await page.keyboard.press("Escape");

    const put = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes(`/workbench/${EDIT}`));
    await page.getByRole("link", { name: "Page", exact: true }).click();
    expect((await put).status()).toBe(200);
    const stored = await (await page.request.get(`/api/pages/${EDIT}?preview=1`)).json();
    const g = (stored.blocks as Array<{ type: string; items: Array<{ caption: string }> }>).find(
      (b) => b.type === "video_gallery",
    )!;
    expect(g.items[0].caption).toBe(description.slice(0, 300));
  });

  test("AC-7: at twelve films + Film gives way to the cap line", async ({ page }) => {
    const twelve = Array.from({ length: 12 }, (_, i) => ({ youtube_id: `TLR-DEMO-${String.fromCharCode(97 + i)}1` })); // a1…l1, unreal (I-5)
    await putPage(page.request, EDIT, [{ type: "video_gallery", aspect: "16:9", items: twelve }]);
    await page.goto(`/workbench/${EDIT}/content`);
    const editor = page.getByRole("group", { name: "Video gallery" });
    await expect(editor.getByRole("list", { name: "Films" }).getByRole("listitem")).toHaveCount(12);
    await expect(editor.getByRole("button", { name: "+ Film" })).toHaveCount(0);
    await expect(editor.getByText("A gallery holds 12 films.")).toBeVisible();
  });

  test("AC-7: at four galleries the picker's gallery row is disabled and says why", async ({ page }) => {
    const one = { type: "video_gallery", aspect: "16:9", items: [{ youtube_id: "TLR-DEMO-01" }] };
    await putPage(page.request, FULL_PAGE, [one, one, one, one]);
    await page.goto(`/workbench/${FULL_PAGE}/content`);
    await page.getByRole("button", { name: /\+\s*panel/i }).first().click();
    await page.getByRole("tab", { name: "Media" }).click(); // BACKLOG-0349
    await page.getByRole("button", { name: /^video or gallery/i }).click();
    const row = page.getByRole("button", { name: /^video gallery/i });
    await expect(row).toBeDisabled();
    await expect(row).toContainText("A page holds 4 video galleries.");
    await expect(page.getByRole("button", { name: /^single video/i })).toBeEnabled();
  });
});

test.describe("BACKLOG-0396 — a description and an upload date per film; VideoObject JSON-LD", () => {
  test.beforeEach(() => {
    test.setTimeout(90_000);
  });

  test("films stored before 1.1.1 save untouched; a changed one holds the save, by name, until described", async ({
    page,
  }) => {
    // As every 1.1.0 page stores a film: no description, no upload date (2026-10-17: jh.com's six).
    const old = [
      { youtube_id: WIDE[1][0], title: WIDE[1][1] },
      { youtube_id: WIDE[2][0], title: WIDE[2][1] },
    ];
    await putPage(page.request, EDIT, [{ type: "video_gallery", aspect: "16:9", items: old }]);
    await page.goto(`/workbench/${EDIT}/content`);
    const editor = page.getByRole("group", { name: "Video gallery" });
    const tile = (n: number) => editor.getByRole("button", { name: `Edit film: ${WIDE[n][1]}` });
    // Untouched, they save; since BACKLOG-0447 AC-2 the flag says search skips them (in red).
    await expect(tile(1)).toContainText("No description: not in search");
    await expect(tile(2)).toContainText("No description: not in search");
    const stored = async () => (await (await page.request.get(`/api/pages/${EDIT}?preview=1`)).json()).blocks[0];
    const leave = () => page.getByRole("link", { name: "Page", exact: true }).click();
    const content = () => page.getByRole("link", { name: "Content", exact: true }).click();

    // Opening a panel is not an edit: no date appears, and nothing is held.
    await tile(1).click();
    const film = page.getByRole("dialog", { name: "Film" });
    await expect(film.getByLabel("Upload date")).toHaveValue("");
    await page.keyboard.press("Escape");

    // A change elsewhere in the gallery saves at once, and the old films go back exactly as stored.
    await editor.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("dialog", { name: "Gallery" }).getByRole("textbox", { name: "Title" }).fill("The old films");
    await page.keyboard.press("Escape");
    let put = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes(`/workbench/${EDIT}`));
    await leave();
    expect((await put).ok()).toBe(true);
    let g = await stored();
    expect(g.title).toBe("The old films");
    expect(g.items).toEqual(old.map((f) => expect.objectContaining(f)));
    for (const f of g.items) expect("description" in f || "upload_date" in f, "untouched, so undated").toBe(false);

    // Changing one old film dates it, and then IT needs a description — named, alone, in the toast.
    await content();
    await tile(1).click();
    await film.getByRole("textbox", { name: "Caption" }).fill("A new caption.");
    await expect(film.getByLabel("Upload date")).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);
    await expect(film.getByText("Add a description to save this film.")).toBeVisible();
    await page.keyboard.press("Escape");
    const puts: string[] = [];
    page.on("request", (r) => {
      if (r.method() === "PUT" && r.url().includes(`/workbench/${EDIT}`)) puts.push(r.url());
    });
    await leave();
    await expect(toasts(page)).toContainText(`Not saved — “${WIDE[1][1]}” needs a description.`);
    expect(puts, "nothing was sent that would drop the stored film").toEqual([]);

    // Described: the next save stores it whole, both fields; the other old film is still untouched.
    await content();
    await tile(1).click();
    await film.getByRole("textbox", { name: "Description" }).fill("How a Tailor site is built.");
    await page.keyboard.press("Escape");
    put = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes(`/workbench/${EDIT}`));
    await leave();
    expect((await put).ok()).toBe(true);
    g = await stored();
    expect(g.items[0]).toMatchObject({
      ...old[0],
      caption: "A new caption.",
      description: "How a Tailor site is built.",
      upload_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    });
    expect("upload_date" in g.items[1]).toBe(false);
  });

  test("the public page states VideoObject JSON-LD for each film that has both, and only those", async ({
    browser,
    request,
  }) => {
    await putPage(request, LD_PAGE, [
      {
        type: "video_gallery",
        aspect: "16:9",
        title: "The DEMO series",
        items: [
          { youtube_id: WIDE[0][0], title: WIDE[0][1], ...TOLD },
          { youtube_id: WIDE[1][0], title: WIDE[1][1] }, // stored before 1.1.1: no node
          { youtube_id: WIDE[2][0], title: WIDE[2][1], ...TOLD, description: "Checkout </script><b>x</b>" },
        ],
      },
      { type: "video", youtube_id: WIDE[3][0], title: WIDE[3][1], ...TOLD },
    ]);
    const v = await visitor(browser, DESKTOP);
    await v.page.goto(`/${LD_PAGE}`);
    const docs = (await v.page.locator('script[type="application/ld+json"]').allTextContents()).map((t) => JSON.parse(t));
    const list = docs.find((d) => d["@type"] === "ItemList" && d.name === "The DEMO series");
    expect(list, "the gallery's ItemList").toBeTruthy();
    expect(list.itemListElement.map((li: { position: number }) => li.position)).toEqual([1, 3]);
    expect(list.itemListElement[0].item).toMatchObject({
      "@type": "VideoObject",
      name: WIDE[0][1],
      description: TOLD.description,
      uploadDate: `${TOLD.upload_date}T12:00:00+00:00`, // ISO 8601 with an offset (Search Console, 2026-10-23)
      embedUrl: `https://www.youtube.com/embed/${WIDE[0][0]}`,
    });
    expect(list.itemListElement[0].item.thumbnailUrl).toMatch(/^https?:\/\/.+/);
    // The author's </script> is data, not markup: it reads back whole and never closed the element.
    expect(list.itemListElement[1].item.description).toBe("Checkout </script><b>x</b>");
    await expect(v.page.locator("b", { hasText: "x" })).toHaveCount(0);
    const single = docs.find((d) => d["@type"] === "VideoObject");
    expect(single).toMatchObject({ name: WIDE[3][1], uploadDate: `${TOLD.upload_date}T12:00:00+00:00` });
    await v.close();
  });
});

test.describe("BACKLOG-0447 — a name without a caption, red when search won't list a film, Watch & read", () => {
  test.beforeEach(() => {
    test.setTimeout(90_000);
  });

  test("AC-1 + AC-5 public: no title under the frames, each film named; one Watch & read, to a published page", async ({
    browser,
    request,
  }) => {
    await seedSearchPages(request);
    const v = await visitor(browser, DESKTOP);
    await checkNameWithoutCaption(v);
    await v.close();
  });

  test("AC-1 editor: a new film's caption is off; its title names the tile's button, not the tile", async ({ page }) => {
    await putPage(page.request, EDIT, [{ type: "video_gallery", aspect: "16:9", items: [{ youtube_id: WIDE[0][0], title: WIDE[0][1], ...TOLD }] }]);
    await page.goto(`/workbench/${EDIT}/content`);
    const editor = page.getByRole("group", { name: "Video gallery" });
    // A stored film (no key) prints its title, as before 1.1.3.
    await expect(editor.getByRole("button", { name: `Edit film: ${WIDE[0][1]}` })).toContainText(WIDE[0][1]);
    await editor.getByRole("button", { name: "+ Film" }).click();
    const film = page.getByRole("dialog", { name: "Film" });
    await film.getByRole("textbox", { name: "YouTube link" }).fill(WIDE[1][0]);
    await film.getByRole("textbox", { name: "Title", exact: true }).fill(WIDE[1][1]);
    await film.getByRole("textbox", { name: "Description" }).fill(TOLD.description);
    const show = film.getByRole("checkbox", { name: "Show the title under the film" });
    await expect(show).not.toBeChecked();
    const tile = editor.getByRole("button", { name: `Edit film: ${WIDE[1][1]}` });
    await expect(tile).not.toContainText(WIDE[1][1]); // the tile prints what the page prints (PQ-23)
    await page.keyboard.press("Escape");
    const put = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes(`/workbench/${EDIT}`));
    await page.getByRole("link", { name: "Page", exact: true }).click();
    expect((await put).ok()).toBe(true);
    const stored = (await (await page.request.get(`/api/pages/${EDIT}?preview=1`)).json()).blocks[0];
    expect(stored.items[0]).not.toHaveProperty("show_title"); // untouched: its bytes unchanged
    expect(stored.items[1]).toMatchObject({ title: WIDE[1][1], show_title: false });
  });

  test("AC-2 editor: an untitled film is red on its tile and in its panel, and still saves", async ({ page }) => {
    await putPage(page.request, EDIT, [{ type: "video_gallery", aspect: "16:9", items: [{ youtube_id: WIDE[0][0], ...TOLD }] }]);
    await page.goto(`/workbench/${EDIT}/content`);
    const editor = page.getByRole("group", { name: "Video gallery" });
    const tile = editor.getByRole("button", { name: "Edit film 1" });
    await expect(tile).toContainText("No title: not in search");
    await tile.click();
    const film = page.getByRole("dialog", { name: "Film" });
    const warning = film.getByText("No title: search engines won't list this film.");
    await expect(warning).toBeVisible();
    // Red with its words (PQ-31), in the field's error voice; axe's colour-contrast rule holds it to AA.
    await expect(film.getByRole("textbox", { name: "Title", exact: true })).toHaveAttribute("aria-invalid", "true");
    await expectNoSeriousA11yViolations(page, "dialog[open]");
    // A flag, not a hold: a caption edit saves the untitled film.
    await film.getByRole("textbox", { name: "Caption" }).fill("Saved without a title.");
    await page.keyboard.press("Escape");
    const put = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes(`/workbench/${EDIT}`));
    await page.getByRole("link", { name: "Page", exact: true }).click();
    expect((await put).ok()).toBe(true);
    const stored = (await (await page.request.get(`/api/pages/${EDIT}?preview=1`)).json()).blocks[0];
    expect(stored.items[0]).toMatchObject({ youtube_id: WIDE[0][0], caption: "Saved without a title." });
    // Titled, the red is gone.
    await page.getByRole("link", { name: "Content", exact: true }).click();
    await tile.click();
    await film.getByRole("textbox", { name: "Title", exact: true }).fill(WIDE[0][1]);
    await expect(film.getByText("No title: search engines won't list this film.")).toHaveCount(0);
    await expect(editor.getByRole("button", { name: `Edit film: ${WIDE[0][1]}` })).not.toContainText("not in search");
  });

  test("AC-5 editor: Featured in offers published pages; an address that is none is red", async ({ page }) => {
    await seedSearchPages(page.request);
    await putPage(page.request, EDIT, [
      { type: "video_gallery", aspect: "16:9", items: [{ youtube_id: WIDE[0][0], title: WIDE[0][1], ...TOLD, featured_in: GONE }] },
    ]);
    await page.goto(`/workbench/${EDIT}/content`);
    const editor = page.getByRole("group", { name: "Video gallery" });
    await editor.getByRole("button", { name: `Edit film: ${WIDE[0][1]}` }).click();
    const film = page.getByRole("dialog", { name: "Film" });
    await expect(film.getByText("That page isn't published: the Watch & read link won't show.")).toBeVisible();
    // Picked, never typed: the list is the site's published pages.
    await film.getByRole("combobox", { name: "Featured in" }).click();
    await page.getByRole("option", { name: WATCH_TARGET, exact: true }).click();
    await expect(film.getByText("That page isn't published", { exact: false })).toHaveCount(0);
    await page.keyboard.press("Escape");
    const put = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes(`/workbench/${EDIT}`));
    await page.getByRole("link", { name: "Page", exact: true }).click();
    expect((await put).ok()).toBe(true);
    const stored = (await (await page.request.get(`/api/pages/${EDIT}?preview=1`)).json()).blocks[0];
    expect(stored.items[0].featured_in).toBe(WATCH_TARGET);
    // The public page of the seeded gallery leaves the unresolved one out (checked in full above).
    const visitorPage = await page.request.get(`/${SEARCH_PAGE}`);
    expect(await visitorPage.text()).not.toContain(`href="/${GONE}"`);
  });
});

test.describe("AC-8 form — the player's form, inherited; axe; Jony's screens", () => {
  test("each frame is the player's: square black stage, a 64px chip, the 9:16 fallback titled", async ({ browser }) => {
    const v = await visitor(browser, DESKTOP);
    await checkForm(v);
    await v.close();
  });

  for (const slug of [WIDE_COVERED, TALL_BARE]) {
    test(`${slug}: no serious axe violations at rest and with the lightbox open`, async ({ browser }) => {
      const v = await visitor(browser, DESKTOP);
      await checkAxe(v, slug);
      await v.close();
    });
  }

  test("Jony's screens: both aspects at 1440, 1280 and 390, at rest and enlarged", async ({ browser }, info) => {
    test.setTimeout(120_000);
    for (const vp of VIEWPORTS) {
      for (const [slug, name] of [
        [WIDE_COVERED, "16x9"],
        [TALL_COVERED, "9x16"],
        [TALL_BARE, "9x16-no-covers"],
      ] as const) {
        const v = await visitor(browser, vp, { deviceScaleFactor: 2 });
        await v.page.goto(`/${slug}`);
        await v.page.waitForLoadState("networkidle");
        await v.page.locator(".tlr-video-gallery").scrollIntoViewIfNeeded();
        await v.page.screenshot({ path: info.outputPath(`${name}-${vp.width}x${vp.height}-rest.png`) });
        if (name !== "9x16-no-covers") {
          await v.page.locator(".tlr-video-gallery .tlr-video-play").nth(1).click();
          await expect(v.page.locator("dialog.tlr-video-lightbox")).toBeVisible();
          await v.page.waitForTimeout(450); // the rise-and-scale settles (--tlr-motion-reveal)
          await v.page.screenshot({ path: info.outputPath(`${name}-${vp.width}x${vp.height}-lightbox.png`) });
        }
        await v.close();
      }
    }
  });
});
