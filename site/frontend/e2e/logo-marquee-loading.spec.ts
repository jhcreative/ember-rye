import { expect, test } from "@playwright/test";

// GALLERY-04 — the logo strip must be COMPLETE, and must not pay twice for it.
//
// John, 2026-09-11: "on initial page load, starts fine then after first round of images
// scroll by we hit a long white space where no logos appear at all - after a bit, another
// round of images pops in." And, on the fix: "we have 22 original images right now should
// not have 44 load events."
//
// The cause was `loading="lazy"` on a strip whose only movement is a `translate` keyframe.
// `translate` does not change LAYOUT position, which is the position laziness is judged
// against, so a logo outside the viewport at load is outside it forever. Measured before
// the fix, forty seconds after the strip was scrolled into view: 7 of 44 images decoded,
// 7 network requests, and the entire second copy never requested at all.
//
// THIS IS A BROWSER TEST AND HAS TO BE. The unit tests pin the markup (which images are
// born eager, which are marked for promotion); only a real browser proves that the
// promotion actually fires, that the strip ends up whole, and that the clone's twenty-two
// come out of cache rather than off the network.
const LOGO_RENDITION = /\/api\/media\/[^?]+\?h=/;

// The page is a FIXTURE, not a real site page (`fixtures.setup.ts`, "provision the
// GALLERY-04 logo strip"): eight distinct logos, two more than the eager count, so the
// visible copy carries both kinds of image and the clone's cache-hit can be counted. A
// default-branded instance has no logo wall of its own, and a spec that skips everywhere is
// a spec that never runs — which is how this defect shipped.
const STRIP_PAGE = "/e2e-logo-strip";
const LOGO_COUNT = 8;

test.use({ storageState: { cookies: [], origins: [] } });

test("every logo in the strip loads, and the clone costs no extra requests", async ({ page }) => {
  test.setTimeout(90_000);

  const urls: string[] = [];
  page.on("response", (r) => {
    if (LOGO_RENDITION.test(r.url())) urls.push(r.url());
  });

  await page.goto(STRIP_PAGE, { waitUntil: "load" });

  const strip = page.locator(".tlr-logo-marquee").first();
  await expect(strip).toHaveCount(1);
  await strip.scrollIntoViewIfNeeded();

  // The promotion is gated on the load event AND on the strip coming within reach, so it
  // is not instant by design. Ten seconds is generous for a handful of ~5 KB renditions
  // and still fails loudly if the promotion never fires at all.
  // Both copies: eight logos rendered twice.
  const imgs = strip.locator("img");
  const total = await imgs.count();
  expect(total).toBe(LOGO_COUNT * 2);

  await expect
    .poll(
      () =>
        imgs.evaluateAll(
          (els) =>
            (els as HTMLImageElement[]).filter((e) => e.complete && e.naturalWidth > 0).length,
        ),
      { timeout: 10_000, message: "every image in both copies of the strip should decode" },
    )
    .toBe(total);

  // AND THE COUNT JOHN ASKED FOR. Both copies carry byte-identical src/srcset, so the
  // clone's images must resolve from cache: distinct URLs is the honest logo count, and
  // the request total must not exceed it. A regression that eager-loads the clone
  // separately shows up here as 2x, which no amount of "it looks fine" would catch.
  const distinct = new Set(urls);
  expect(distinct.size, "one request per distinct logo").toBe(LOGO_COUNT);
  expect(
    urls.length,
    `the clone must come from cache: ${urls.length} requests for ${distinct.size} logos`,
  ).toBeLessThanOrEqual(distinct.size);
});

test("a reader who asks for less motion still gets every logo", async ({ browser }) => {
  // Under reduced motion the stylesheet drops the animation and makes the strip a native
  // horizontal scroller, so laziness would work there — but the promotion must not be
  // skipped or a keyboard reader scrolling the strip meets the same holes.
  const ctx = await browser.newContext({ reducedMotion: "reduce" });
  const page = await ctx.newPage();
  try {
    await page.goto(STRIP_PAGE, { waitUntil: "load" });
    const strip = page.locator(".tlr-logo-marquee").first();
    await expect(strip).toHaveCount(1);
    await strip.scrollIntoViewIfNeeded();
    const imgs = strip.locator("img");
    const total = await imgs.count();
    await expect
      .poll(
        () =>
          imgs.evaluateAll(
            (els) =>
              (els as HTMLImageElement[]).filter((e) => e.complete && e.naturalWidth > 0)
                .length,
          ),
        { timeout: 10_000 },
      )
      .toBe(total);
  } finally {
    await ctx.close();
  }
});
