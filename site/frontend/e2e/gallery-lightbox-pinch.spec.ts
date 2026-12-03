import { expect, test, type APIRequestContext } from "@playwright/test";

import { expectOk } from "./expect-response";
import { imageScale, pageScale, phoneContext, pinchOut } from "./pinch";
import { solidPng } from "./png";

// BACKLOG-0521 — the gallery lightbox's pinch and pan moved into lib/photo-pinch.ts, shared with
// the post cover. This holds the gallery to exactly what it did before the move (John,
// 2026-09-02): two fingers zoom the photo alone, the ✕, counter and arrows stay put, the page
// never zooms, and the next photo opens at rest. Green on v1.1.7 and after; the cover's half is
// in the blog module's feature-cover spec.
//
// Hermetic (PQ-7): the spec uploads its own photo and provisions its own page and gallery.

const SLUG = "e2e-lightbox-pinch";
const GALLERY = "e2e-lightbox-pinch-grid";
// Big enough to draw at the phone's full width; a 2×2 swatch would draw at 2px (never enlarged
// past its own pixels) and give two fingers nothing to spread on.
const W = 1600;
const H = 1200;

async function provision(request: APIRequestContext): Promise<void> {
  const name = `e2e-pinch-${Date.now()}.png`;
  const up = await request.post("/api/media", {
    multipart: { file: { name, mimeType: "image/png", buffer: solidPng(W, H, [70, 96, 120]) }, name },
  });
  expect(up.status(), `media upload failed: ${await up.text()}`).toBe(201);
  const media = (await up.json()).id as string;
  const gallery = {
    name: GALLERY,
    title: "Pinch lightbox",
    layout: "grid",
    lightbox: true,
    items: [
      { media_id: media, alt: "pinch one, a test swatch", caption: "pinch caption one" },
      { media_id: media, alt: "pinch two, a test swatch" },
    ],
  };
  const found = await request.get(`/api/pages/${SLUG}?preview=1`);
  if (found.status() === 404) {
    await expectOk(
      await request.post("/api/pages", {
        data: { slug: SLUG, title: "Lightbox Pinch", html: "", js: "", scss: "", nav_area: "private" },
      }),
      "could not create the pinch fixture page",
    );
  }
  await expectOk(
    await request.put(`/api/pages/${SLUG}`, {
      data: {
        title: "Lightbox Pinch",
        html: "",
        js: "",
        scss: "",
        status: "published",
        content_mode: "blocks",
        blocks: [{ type: "image", gallery_name: GALLERY }],
        galleries: [gallery],
      },
    }),
    "could not put the pinch fixture page",
  );
  // An `image` block resolves `gallery_name` against the SITE registry (see fixtures.setup.ts).
  const settings = await request.get("/api/site-settings");
  await expectOk(settings, "site settings unreadable");
  const others = ((await settings.json()).galleries ?? []).filter((g: { name?: string }) => g?.name !== GALLERY);
  await expectOk(
    await request.put("/api/site-settings", { data: { galleries: [...others, gallery] } }),
    "could not bind the pinch gallery site-wide",
  );
}

test("BACKLOG-0521: the gallery lightbox still pinch-zooms the photo alone, and the next photo opens at rest", async ({
  page,
  browser,
  baseURL,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "two-point touch is CDP input, Chromium only");
  await provision(page.request);

  const ctx = await phoneContext(browser, baseURL, 390);
  const p = await ctx.newPage();
  await p.goto(`/${SLUG}`);
  await p.locator(`[data-gallery="${GALLERY}"] .tlr-gallery-zoom-trigger`).first().tap();
  const dialog = p.locator("dialog.tlr-gallery-zoom");
  await expect(dialog).toHaveJSProperty("open", true);
  const img = dialog.locator(".tlr-gallery-zoom-image");
  await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBe(W);
  await p.waitForTimeout(400); // the dialog's open motion has settled

  const chrome = [".tlr-gallery-zoom-close", ".tlr-gallery-zoom-counter", ".tlr-gallery-zoom-next"].map((s) =>
    dialog.locator(s),
  );
  const before = await Promise.all(chrome.map((c) => c.boundingBox()));

  await pinchOut(p, img);
  expect(await imageScale(img)).toBeGreaterThan(1.5);
  expect(await pageScale(p)).toBe(1);
  expect(await Promise.all(chrome.map((c) => c.boundingBox()))).toEqual(before);

  // Next: the new photo opens at rest, never mid-zoom from the last one.
  await dialog.locator(".tlr-gallery-zoom-next").tap();
  await expect(dialog.locator(".tlr-gallery-zoom-counter")).toHaveText("2 / 2");
  await expect.poll(() => imageScale(img)).toBe(1);
  await ctx.close();
});
