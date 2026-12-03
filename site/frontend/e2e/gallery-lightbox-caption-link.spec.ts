import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { expectOk } from "./expect-response";

// BACKLOG-0502 — the lightbox's caption and its "View →" link stack; they never overlap.
//
// Red on v1.1.5: both were absolutely positioned against the dialog's bottom (the caption at 0,
// the link at 8px), so an item with a caption AND an href printed the link through the
// caption's last line. Done-when 4: the link's box does not intersect the caption text's box,
// with a caption that wraps to two lines, at 320, 768 and 1440 wide. Done-when 2: a caption
// alone and a link alone keep their own layout.
//
// Hermetic (PQ-7): the spec uploads its own image and provisions its own page + site gallery.

const SLUG = "e2e-lightbox-caption-link";
const GALLERY = "e2e-lightbox-caption-link";
const LONG =
  "hand forged sterling silver ring with an emerald cut diamond, set low in a bezel of recycled gold, " +
  "photographed on slate in the morning light of the studio window, then again at dusk beside the " +
  "bench where it was finished, so the stone reads true in both warm and cool light";

const PNG_2X2 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGM8UaHBwMDAxAAGABGqAWwlOJ85AAAAAElFTkSuQmCC",
  "base64",
);

async function provision(request: APIRequestContext): Promise<void> {
  const up = await request.post("/api/media", {
    multipart: {
      file: {
        name: "e2e-caption-link.png",
        mimeType: "image/png",
        buffer: PNG_2X2,
      },
      name: `e2e-caption-link-${Date.now()}.png`,
    },
  });
  expect(up.status(), `media upload failed: ${await up.text()}`).toBe(201);
  const media = (await up.json()).id as string;
  const gallery = {
    name: GALLERY,
    title: "Caption and link",
    layout: "grid",
    lightbox: true,
    items: [
      {
        media_id: media,
        alt: "both, a test swatch",
        caption: LONG,
        href: "/about",
      },
      {
        media_id: media,
        alt: "caption only, a test swatch",
        caption: "a caption alone",
      },
      { media_id: media, alt: "link only, a test swatch", href: "/about" },
    ],
  };

  const found = await request.get(`/api/pages/${SLUG}?preview=1`);
  if (found.status() === 404) {
    await expectOk(
      await request.post("/api/pages", {
        data: {
          slug: SLUG,
          title: "Caption and Link",
          html: "",
          js: "",
          scss: "",
          nav_area: "private",
        },
      }),
      "could not create the caption-link fixture page",
    );
  }
  await expectOk(
    await request.put(`/api/pages/${SLUG}`, {
      data: {
        title: "Caption and Link",
        html: "",
        js: "",
        scss: "",
        status: "published",
        content_mode: "blocks",
        blocks: [{ type: "image", gallery_name: GALLERY }],
        galleries: [gallery],
      },
    }),
    "could not put the caption-link fixture page",
  );
  const settings = await request.get("/api/site-settings");
  await expectOk(settings, "site settings unreadable");
  const others = ((await settings.json()).galleries ?? []).filter(
    (g: { name?: string }) => g?.name !== GALLERY,
  );
  await expectOk(
    await request.put("/api/site-settings", {
      data: { galleries: [...others, gallery] },
    }),
    "could not bind the caption-link gallery site-wide",
  );
}

const zoom = (page: Page) => page.locator("dialog.tlr-gallery-zoom");

async function openItem(page: Page, index: number): Promise<void> {
  await page.goto(`/${SLUG}`);
  const section = page.locator(`[data-gallery="${GALLERY}"]`);
  // The enhancer has run once the linked items are promoted to lightbox triggers.
  await expect(section.locator(`.tlr-gallery-link[role="button"]`)).toHaveCount(
    2,
  );
  const triggers = section.locator(
    `.tlr-gallery-zoom-trigger, .tlr-gallery-link[role="button"]`,
  );
  const target = section.locator(".tlr-gallery-figure").nth(index);
  const trigger = target
    .locator(`.tlr-gallery-zoom-trigger, .tlr-gallery-link[role="button"]`)
    .first();
  await expect(triggers.first()).toBeVisible();
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(zoom(page)).toBeVisible();
}

/**
 * The rendered box of the caption's TEXT (a Range over its words), not the scrim's. Before 0502
 * the words sat directly in the figcaption; after, in its text span. Measuring either keeps the
 * red honest: on v1.1.5 this fails on the overlap, not on a missing selector.
 */
async function captionTextBox(page: Page) {
  return zoom(page)
    .locator(".tlr-gallery-zoom-caption")
    .evaluate((cap) => {
      const el = cap.querySelector(".tlr-gallery-zoom-caption-text") ?? cap;
      const r = document.createRange();
      r.selectNodeContents(
        el.firstChild?.nodeType === Node.TEXT_NODE ? el.firstChild : el,
      );
      const b = r.getBoundingClientRect();
      return {
        x: b.x,
        y: b.y,
        width: b.width,
        height: b.height,
        lines: r.getClientRects().length,
      };
    });
}

test.describe("BACKLOG-0502 the lightbox caption and its link stack", () => {
  test.beforeEach(async ({ page }) => {
    await provision(page.request);
  });

  for (const width of [320, 768, 1440]) {
    test(`done-when 1, 4 — ${width}px: a two-line caption and the link never overlap`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await openItem(page, 0);
      const link = zoom(page).locator(".tlr-gallery-zoom-link");
      await expect(link).toBeVisible();
      const text = await captionTextBox(page);
      expect(text.lines, "the fixture caption must wrap").toBeGreaterThan(1);
      const l = (await link.boundingBox())!;
      const intersects =
        l.x < text.x + text.width &&
        text.x < l.x + l.width &&
        l.y < text.y + text.height &&
        text.y < l.y + l.height;
      expect(
        intersects,
        `link ${JSON.stringify(l)} crosses caption ${JSON.stringify(text)}`,
      ).toBe(false);
      // The link sits beneath the text, inside the one scrim (done-when 3).
      expect(l.y).toBeGreaterThanOrEqual(text.y + text.height - 1);
      const scrim = (await zoom(page)
        .locator(".tlr-gallery-zoom-caption")
        .boundingBox())!;
      expect(l.y + l.height).toBeLessThanOrEqual(scrim.y + scrim.height + 1);
    });
  }

  test("done-when 2 — a caption alone shows no link; a link alone shows no caption text", async ({
    page,
  }) => {
    await openItem(page, 1);
    await expect(
      zoom(page).locator(".tlr-gallery-zoom-caption-text"),
    ).toHaveText("a caption alone");
    await expect(zoom(page).locator(".tlr-gallery-zoom-link")).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(zoom(page)).toBeHidden();

    await openItem(page, 2);
    await expect(zoom(page).locator(".tlr-gallery-zoom-link")).toBeVisible();
    await expect(
      zoom(page).locator(".tlr-gallery-zoom-caption-text"),
    ).toHaveText("");
  });
});
