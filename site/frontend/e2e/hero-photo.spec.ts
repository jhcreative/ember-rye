import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// BACKLOG-0594 — the photo hero's arrival in a real browser, against the running stack (PP-14).
// The unit suites pin the markup and the reveal's steps; this proves what only an engine shows:
//   done-when 2  the first frame's ground is the preview (a data URI), never flat ink
//   done-when 3  the photo layer is transparent until the photo is decoded, then shown whole
//   done-when 4  saving the hero warms it: the page read carries the preview without a request
//   done-when 5  one fetch for the photo, the rung the CSS chose
// With script off the photo is never hidden.

const SLUG = "hero-photo-0594";

async function provision(request: APIRequestContext): Promise<void> {
  const media = await request.get("/api/media?limit=1");
  expect(media.ok(), "media library unreadable").toBe(true);
  const body = await media.json();
  const items = Array.isArray(body) ? body : (body.items ?? []);
  expect(items.length, "no library image to build an image hero from").toBeGreaterThan(0);
  if ((await request.get(`/api/pages/${SLUG}?preview=1`)).status() === 404) {
    const made = await request.post("/api/pages", {
      data: { slug: SLUG, title: "Hero photo", html: "", js: "", scss: "", nav_area: "private" },
    });
    expect(made.ok(), `could not create ${SLUG}: ${made.status()}`).toBe(true);
  }
  const res = await request.put(`/api/pages/${SLUG}`, {
    data: {
      title: "Hero photo",
      html: "<p>Body.</p>",
      js: "",
      scss: "",
      status: "published",
      content_mode: "code",
      hero_layout: "image_hero",
      hero_media_id: items[0].id,
    },
  });
  expect(res.ok(), `could not provision ${SLUG}: ${res.status()} ${await res.text()}`).toBe(true);
  // The save warms the hero in the background; the preview appears once every rung is rendered.
  await expect
    .poll(async () => (await (await request.get(`/api/pages/${SLUG}`)).json()).hero_preview, {
      timeout: 60_000,
      message: "the save never produced a preview (the warm did not run)",
    })
    .not.toBeNull();
}

test.beforeAll(async ({ playwright, baseURL }) => {
  const request = await playwright.request.newContext({ baseURL, storageState: "e2e/.auth/admin.json" });
  await provision(request);
  await request.dispose();
});

const photoLayer = (page: Page) =>
  page.evaluate(() => {
    const hero = document.querySelector(".tlr-hero");
    const layer = hero?.querySelector(".tlr-hero__image");
    if (!hero || !layer) return null;
    const own = getComputedStyle(layer);
    const photo = getComputedStyle(layer, "::before");
    return {
      state: hero.getAttribute("data-hero-photo"),
      ground: own.backgroundImage,
      photoUrl: photo.backgroundImage,
      opacity: Number(photo.opacity),
    };
  });

test("the first frame is the preview, and the photo arrives once, decoded, in one fetch", async ({ page }) => {
  const fetched: string[] = [];
  let release: () => void = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route("**/api/media/**", async (route) => {
    fetched.push(route.request().url());
    await held;
    await route.continue();
  });
  await page.goto(`/${SLUG}`, { waitUntil: "domcontentloaded" });

  const first = await photoLayer(page);
  expect(first, "no image hero rendered").not.toBeNull();
  expect(first!.ground, "the first frame's ground is not the preview").toContain("data:image/webp;base64,");
  expect(first!.state).toBe("wait");
  expect(first!.opacity, "the photo layer shows before the photo is decoded").toBe(0);
  expect(first!.photoUrl).toContain("use=hero");

  release();
  await expect.poll(async () => (await photoLayer(page))?.state).toMatch(/^(in|now)$/);
  await expect.poll(async () => (await photoLayer(page))?.opacity).toBe(1);

  const photos = fetched.filter((u) => u.includes("use=hero"));
  expect(photos, `expected one hero fetch, got ${photos.join(", ")}`).toHaveLength(1);
  expect(first!.photoUrl).toContain(new URL(photos[0]).search);
});

test.describe("with script off", () => {
  test.use({ javaScriptEnabled: false });

  test("the photo is never hidden", async ({ page }) => {
    await page.goto(`/${SLUG}`);
    const layer = await photoLayer(page);
    expect(layer?.state).toBe("");
    expect(layer?.opacity).toBe(1);
    expect(layer?.ground).toContain("data:image/webp;base64,");
  });
});
