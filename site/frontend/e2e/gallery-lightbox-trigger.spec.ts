import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { expectNoSeriousA11yViolations } from "./axe";
import { expectOk } from "./expect-response";

// BACKLOG-0318 — the gallery lightbox trigger is a real <button>, not a role="button" figure.
//
// AC-1: axe with `aria-allowed-role` on a page carrying a lightbox gallery in BOTH layouts
// reports nothing. Red on v1.0.1: the enhancer put role="button" on every unlinked item's
// <figure> (2 per gallery here), which ARIA forbids. AC-3: keyboard parity — Tab reaches
// each image, Enter and Space open the lightbox, Escape hands focus back to the same trigger.
//
// Hermetic (PQ-7): the spec uploads its own image and provisions its own page + site-bound
// galleries, so it passes on a cold scaffold.

const SLUG = "e2e-lightbox-trigger";
const SLIDE = "e2e-lightbox-slide";
const GRID = "e2e-lightbox-grid";

const PNG_2X2 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGM8UaHBwMDAxAAGABGqAWwlOJ85AAAAAElFTkSuQmCC",
  "base64",
);

/** Three items: a captioned unlinked one, a bare unlinked one, and a linked one. */
function binding(name: string, layout: "slide" | "grid", media: string) {
  return {
    name,
    title: layout === "slide" ? "Slide lightbox" : "Grid lightbox",
    layout,
    lightbox: true,
    items: [
      { media_id: media, alt: `${layout} one, a test swatch`, caption: `${layout} caption one` },
      { media_id: media, alt: `${layout} two, a test swatch` },
      { media_id: media, alt: `${layout} three, a test swatch`, href: "/about" },
    ],
  };
}

async function provision(request: APIRequestContext): Promise<void> {
  const up = await request.post("/api/media", {
    multipart: {
      file: { name: "e2e-lightbox.png", mimeType: "image/png", buffer: PNG_2X2 },
      name: `e2e-lightbox-${Date.now()}.png`,
    },
  });
  expect(up.status(), `media upload failed: ${await up.text()}`).toBe(201);
  const media = (await up.json()).id as string;
  const galleries = [binding(SLIDE, "slide", media), binding(GRID, "grid", media)];

  const found = await request.get(`/api/pages/${SLUG}?preview=1`);
  if (found.status() === 404) {
    const created = await request.post("/api/pages", {
      data: { slug: SLUG, title: "Lightbox Trigger", html: "", js: "", scss: "", nav_area: "private" },
    });
    await expectOk(created, "could not create the lightbox fixture page");
  }
  const put = await request.put(`/api/pages/${SLUG}`, {
    data: {
      title: "Lightbox Trigger",
      html: "",
      js: "",
      scss: "",
      status: "published",
      content_mode: "blocks",
      blocks: [
        { type: "image", gallery_name: SLIDE },
        { type: "image", gallery_name: GRID },
      ],
      galleries,
    },
  });
  await expectOk(put, "could not put the lightbox fixture page");

  // An `image` block resolves `gallery_name` against the SITE registry (see fixtures.setup.ts).
  const settings = await request.get("/api/site-settings");
  await expectOk(settings, "site settings unreadable");
  const others = ((await settings.json()).galleries ?? []).filter(
    (g: { name?: string }) => g?.name !== SLIDE && g?.name !== GRID,
  );
  await expectOk(
    await request.put("/api/site-settings", { data: { galleries: [...others, ...galleries] } }),
    "could not bind the lightbox galleries site-wide",
  );
}

async function open(page: Page): Promise<void> {
  await page.goto(`/${SLUG}`);
  for (const name of [SLIDE, GRID]) {
    await expect(page.locator(`[data-gallery="${name}"] .tlr-gallery-zoom-trigger`)).toHaveCount(2);
  }
  // The enhancer has run once the linked item is promoted — triggers before that are inert.
  await expect(page.locator(`[data-gallery="${GRID}"] .tlr-gallery-link[role="button"]`)).toHaveCount(1);
}

const zoom = (page: Page) => page.locator("dialog.tlr-gallery-zoom");

async function closeWithEscape(page: Page, trigger: Locator): Promise<void> {
  await page.keyboard.press("Escape");
  await expect(zoom(page)).toBeHidden();
  await expect(trigger).toBeFocused();
}

test.describe("BACKLOG-0318 the lightbox trigger is a real button", () => {
  test.beforeEach(async ({ page }) => {
    await provision(page.request);
  });

  test("AC-1 — slide and grid: no figure carries a role; axe with aria-allowed-role is clean", async ({
    page,
  }) => {
    await open(page);
    await expect(page.locator(".tlr-gallery-figure[role]")).toHaveCount(0);
    for (const name of [SLIDE, GRID]) {
      const triggers = page.locator(`[data-gallery="${name}"] .tlr-gallery-zoom-trigger`);
      await expect(triggers.first()).toHaveJSProperty("tagName", "BUTTON");
      await expect(triggers.first()).toHaveAttribute("aria-haspopup", "dialog");
    }
    // Label in name (WCAG 2.5.3): the caption a sighted reader sees opens the button's name.
    await expect(
      page.getByRole("button", { name: /^grid caption one\b/ }),
    ).toHaveCount(1);

    const { violations } = await expectNoSeriousA11yViolations(page, ".tlr-gallery", {
      publicPage: true,
    });
    expect(violations.map((v) => v.id)).not.toContain("aria-allowed-role");
  });

  for (const name of [SLIDE, GRID]) {
    test(`AC-3 — ${name}: Tab reaches each image, Enter/Space open, Escape returns focus`, async ({
      page,
    }) => {
      await open(page);
      const section = page.locator(`[data-gallery="${name}"]`);
      const [first, second] = [0, 1].map((i) => section.locator(".tlr-gallery-zoom-trigger").nth(i));
      const link = section.locator(".tlr-gallery-link");

      await first.focus();
      await page.keyboard.press("Tab");
      await expect(second).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(link).toBeFocused();

      await first.focus();
      await page.keyboard.press("Enter");
      await expect(zoom(page)).toBeVisible();
      await expect(zoom(page).locator(".tlr-gallery-zoom-caption")).toHaveText(/caption one/);
      await closeWithEscape(page, first);

      await second.focus();
      await page.keyboard.press(" ");
      await expect(zoom(page)).toBeVisible();
      await expect(zoom(page).locator(".tlr-gallery-zoom-counter")).toHaveText("2 / 3");
      await closeWithEscape(page, second);

      // Linked items are unchanged: still the <a>, still opening the lightbox.
      await link.focus();
      await page.keyboard.press("Enter");
      await expect(zoom(page)).toBeVisible();
      await closeWithEscape(page, link);
    });
  }

  test("pointer parity — a click on the caption overlay still opens the lightbox", async ({ page }) => {
    await open(page);
    const caption = page.locator(`[data-gallery="${GRID}"] .tlr-gallery-caption`).first();
    await caption.scrollIntoViewIfNeeded();
    const box = await caption.boundingBox();
    expect(box, "the caption has no box to click").not.toBeNull();
    await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await expect(zoom(page)).toBeVisible();
  });
});
