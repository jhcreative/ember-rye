import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { expectOk } from "./expect-response";

/**
 * HERO-02 — the Text Hero, and the Image Hero it now shares a shell with.
 *
 * WHY THE IMAGE HERO IS IN THIS FILE. HERO-02 extracted ~470 lines of tuned chrome out of
 * ImageHero into HeroShell so both layouts share one settle. That refactor was verified by
 * compiling the old stylesheet against the new pair and diffing the rules — real, but a
 * static proof. The browser assertion that would have backed it up does not exist:
 * `hero-layout.spec.ts`'s entire Image-hero bucket is quarantined (`test.fixme`, 2026-07-25)
 * because it asserts against an OLDER seed — it expects `/` to be an image hero named
 * "Tailor", and migration 0035 made home a plain three-page client seed. The bucket is
 * stale, not broken, and repairing it is its own piece of work.
 *
 * So this file provisions its OWN pages and asserts both layouts. It does not depend on
 * what the seed happens to contain, which is the failure mode that quarantined the bucket
 * in the first place (PQ-7 — clean state by construction).
 *
 * Both pages are `nav_area: "private"`: top-level but outside the 5-pillar cap and out of
 * the public nav, so provisioning cannot trip PILLAR_LIMIT or change what a visitor sees.
 */

const TEXT_SLUG = "e2e-hero-text";
const IMAGE_SLUG = "e2e-hero-image";
const BANNER_SLUG = "e2e-hero-banner";

const HERO_TEXT = {
  eyebrow: "From the founder",
  headline: "Every site we build is made to be handed over.",
  body: "First paragraph of the standfirst copy.\n\nSecond paragraph, after a blank line.",
  cta: { type: "cta", label: "See the menu", href: "/menu" },
  code: {
    type: "code",
    html: '<div class="e2e-panel">Panel content</div>',
    js: "",
    scss: ".e2e-panel { color: rgb(1, 2, 3); }",
  },
};

/** The settle is scroll-linked; --hero-p is the one number that drives all of it. */
async function heroProgress(page: Page): Promise<number> {
  return Number(
    await page.evaluate(() =>
      getComputedStyle(document.querySelector(".tlr-hero")!).getPropertyValue("--hero-p"),
    ),
  );
}

async function computed(page: Page, sel: string, prop: string): Promise<string> {
  return page.evaluate(
    ([s, p]) => getComputedStyle(document.querySelector(s as string)!).getPropertyValue(p as string),
    [sel, prop],
  );
}

/** Scroll past the settle distance and let the scroll-linked update land. */
async function settle(page: Page) {
  await page.evaluate(() => window.scrollTo(0, Math.ceil(window.innerHeight * 1.2)));
  await expect.poll(() => heroProgress(page), { timeout: 5_000 }).toBeGreaterThan(0.9);
}

async function putPage(
  request: APIRequestContext,
  slug: string,
  title: string,
  hero: Record<string, unknown>,
) {
  const existing = await request.get(`/api/pages/${slug}?preview=1`);
  const body = {
    title,
    html: "",
    js: "",
    scss: "",
    content_mode: "blocks",
    blocks: [
      {
        type: "section",
        headline: { type: "h2", inlines: [{ text: "Below the hero" }] },
        content: [{ type: "p", inlines: [{ text: "Body content under the arrival." }] }],
      },
    ],
    nav_area: "private",
    status: "published",
    ...hero,
  };
  // CREATE-THEN-PUT, always, and the second half is not belt-and-braces.
  //
  // `POST /api/pages` creates a DRAFT — deliberately (ADR-0010: a page is invisible until
  // an admin publishes it). A draft renders 404 to the anonymous page view, so a spec that
  // only POSTed passed on every warm re-run and failed the FIRST run against a cold
  // scaffold, which is the only kind CI builds. Caught exactly that way here.
  if (!existing.ok()) {
    const created = await request.post("/api/pages", { data: { slug, ...body } });
    expect(
      created.ok(),
      `could not create ${slug}: ${created.status()} ${await created.text()}`,
    ).toBe(true);
  }
  const res = await request.put(`/api/pages/${slug}`, { data: body });
  expect(res.ok(), `could not provision ${slug}: ${res.status()} ${await res.text()}`).toBe(
    true,
  );

  // Assert the state the tests actually depend on, rather than trusting two 2xxs.
  const check = await request.get(`/api/pages/${slug}`);
  await expectOk(check, `${slug} is not publicly readable after provisioning`);
  expect((await check.json()).status, `${slug} did not publish`).toBe("published");
}

test.beforeAll(async ({ playwright, baseURL }) => {
  const request = await playwright.request.newContext({
    baseURL,
    storageState: "e2e/.auth/admin.json",
  });

  // The image hero needs a real media row. The library is seeded by fixtures.setup.ts;
  // take the first image rather than uploading another.
  const media = await request.get("/api/media?limit=1");
  await expectOk(media, "media library unreadable");
  const mediaBody = await media.json();
  const items = Array.isArray(mediaBody) ? mediaBody : (mediaBody.items ?? []);
  expect(items.length, "no seeded library image to build an image hero from").toBeGreaterThan(0);

  await putPage(request, TEXT_SLUG, "Text Hero", {
    hero_layout: "text_hero",
    hero_text: HERO_TEXT,
  });
  await putPage(request, IMAGE_SLUG, "Image Hero", {
    hero_layout: "image_hero",
    hero_media_id: items[0].id,
  });
  // BACKLOG-0148 — the same composition, in flow: the banner carries the hero's copy and a
  // ground image, and must render none of the arrival.
  await putPage(request, BANNER_SLUG, "Text Banner", {
    hero_layout: "text_banner",
    hero_text: HERO_TEXT,
    hero_media_id: items[0].id,
  });
  await request.dispose();
});

test.describe("HERO-02 — the Text Hero composition", () => {
  test("renders all five slots, with the headline as the page's only h1", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/${TEXT_SLUG}`);

    await expect(page.locator(".tlr-hero")).toBeVisible();
    await expect(page.locator(".tlr-hero__eyebrow")).toHaveText("From the founder");
    await expect(page.locator("h1.tlr-hero__headline")).toHaveText(HERO_TEXT.headline);

    // AC-5 / AEO: the headline is the h1, and there is exactly one on the page. The page
    // TITLE ("Text Hero") is deliberately not rendered in the hero (John, req 2).
    await expect(page.locator("h1")).toHaveCount(1);
    await expect(page.locator(".tlr-hero")).not.toContainText("Text Hero");

    // Blank lines became paragraphs — the RENDERER's decision, not author markup.
    await expect(page.locator(".tlr-hero__body p")).toHaveCount(2);

    // A complete CTA renders as a real link to its allow-listed destination.
    await expect(page.locator("a.tlr-hero__cta")).toHaveAttribute("href", "/menu");

    // The code slot rendered, and its scoped CSS applied to it — which is only true if
    // the server scoped against the same anchor the component rendered.
    await expect(page.locator(".tlr-hero__code .e2e-panel")).toHaveText("Panel content");
    expect(await computed(page, ".e2e-panel", "color")).toBe("rgb(1, 2, 3)");
  });

  test("every slot renders in the SAME colour", async ({ page }) => {
    // John's rule for this hero: one text colour throughout, and it is --tlr-hero-text —
    // which contrast.ts derives as the brand BACKGROUND when that clears AA against the
    // primary, white when it does not. So the AA guarantee is inherited from one validated
    // token rather than argued per element.
    //
    // The eyebrow's colour was tried as body ink alongside its font/size change (John,
    // 2026-08-16) and reverted the same session: visibly under-contrast on the first real
    // photo-backed Text Hero it was checked against, exactly the risk this token exists to
    // guard against. Colour parity across all four slots holds again; only the eyebrow's
    // font-family and size changed for good (see the test below).
    //
    // Asserted because it broke exactly once and invisibly: a global
    // `h1, h2, h3 { color: var(--tlr-color-heading) }` applies DIRECTLY to the headline,
    // and a direct declaration beats the colour inherited from .tlr-hero__copy. The
    // headline alone came out in the brand heading colour. Nothing else on the page could
    // have told us — it is only wrong relative to its own siblings.
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/${TEXT_SLUG}`);
    const colours = await page.evaluate(() =>
      [".tlr-hero__eyebrow", ".tlr-hero__headline", ".tlr-hero__body p", ".tlr-hero__cta"].map(
        (sel) => {
          const el = document.querySelector(sel);
          return el ? getComputedStyle(el).color : `MISSING:${sel}`;
        },
      ),
    );
    expect(new Set(colours).size, `slots disagree on colour: ${colours.join(" | ")}`).toBe(1);
    // ...and it is the hero token, not merely "consistent". Four slots agreeing on the
    // WRONG colour would satisfy the check above.
    const heroText = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue("--tlr-hero-text").trim(),
    );
    expect(heroText).not.toBe("");
    const resolved = await page.evaluate((c) => {
      const probe = document.createElement("span");
      probe.style.color = c;
      document.body.appendChild(probe);
      const out = getComputedStyle(probe).color;
      probe.remove();
      return out;
    }, heroText);
    expect(colours[0]).toBe(resolved);
  });

  test("the eyebrow renders in body FONT and SIZE — not the utility voice", async ({ page }) => {
    // John, 2026-08-16: the eyebrow reads as the page's own running copy, not as hero
    // chrome — Voice 2 (body-aliased), same as `body` itself, so it can never independently
    // drift back to the utility voice (`--tlr-font-ui` was aliased correctly in source but
    // still rendered as Roboto on a live instance; this asserts against `--tlr-font-body`
    // directly so there is no alias left to drift). Colour is deliberately NOT asserted
    // equal to body here — see the test above; the eyebrow keeps the hero's own colour.
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/${TEXT_SLUG}`);
    const [eyebrow, bodyEl] = await page.evaluate(() => {
      const pick = (el: Element) => {
        const cs = getComputedStyle(el);
        return { fontFamily: cs.fontFamily, fontSize: cs.fontSize };
      };
      return [pick(document.querySelector(".tlr-hero__eyebrow")!), pick(document.body)];
    });
    expect(eyebrow.fontFamily).toBe(bodyEl.fontFamily);
    expect(eyebrow.fontSize).toBe(bodyEl.fontSize);
  });

  test("the after-scroll eyebrow duplicate matches the hero eyebrow's voice, not the page's utility chrome", async ({
    page,
  }) => {
    // The bug this guards (John, 2026-08-16): `.tlr-hero-column-eyebrow` (page-view.tsx)
    // renders the SAME text as `.tlr-hero__eyebrow` once the fixed hero has faded out on
    // scroll, but shares its base LAYOUT class (`.tlr-page-eyebrow`) with a semantically
    // different thing — a module item's chrome/section label, correctly Voice-1-utility
    // (Roboto Condensed, uppercase, PQ-22). Without its own override the duplicate silently
    // inherited that voice: the eyebrow read as body copy at the top of the page and
    // flipped to utility-chrome/ALL CAPS the moment you scrolled — same text, two voices.
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/${TEXT_SLUG}`);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    const [restEyebrow, scrolledEyebrow] = await page.evaluate(() => {
      const pick = (el: Element) => {
        const cs = getComputedStyle(el);
        return { fontFamily: cs.fontFamily, fontSize: cs.fontSize, textTransform: cs.textTransform };
      };
      return [
        pick(document.querySelector(".tlr-hero__eyebrow")!),
        pick(document.querySelector(".tlr-hero-column-eyebrow")!),
      ];
    });
    expect(scrolledEyebrow.textTransform).toBe("none");
    expect(scrolledEyebrow.fontFamily).toBe(restEyebrow.fontFamily);
    expect(scrolledEyebrow.fontSize).toBe(restEyebrow.fontSize);
  });

  test("the code slot is scoped to data-hero-code, NOT the page's own anchor", async ({
    page,
  }) => {
    // The bug this guards is silent: buildIife resolves its root with querySelector (first
    // match in document order, and the hero renders before the body) and slider-enhance
    // queries the bare [data-page]. Sharing the anchor would hand both the wrong element.
    await page.goto(`/${TEXT_SLUG}`);
    await expect(page.locator(`.tlr-hero__code[data-hero-code="${TEXT_SLUG}"]`)).toHaveCount(1);
    // The page body keeps its own anchor, and the hero does not carry one.
    await expect(page.locator(`[data-page="${TEXT_SLUG}"]`)).toHaveCount(1);
    await expect(page.locator(`.tlr-hero [data-page]`)).toHaveCount(0);
  });

  test("settles: the headline docks into the band, the other slots fade out", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/${TEXT_SLUG}`);

    // AT REST — full image layer, band hidden, every slot visible.
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => heroProgress(page)).toBeLessThan(0.05);
    expect(Number(await computed(page, ".tlr-hero__image", "opacity"))).toBeGreaterThan(0.95);
    expect(Number(await computed(page, ".tlr-hero__band", "opacity"))).toBeLessThan(0.05);
    expect(Number(await computed(page, ".tlr-hero__eyebrow", "opacity"))).toBeGreaterThan(0.95);
    const restSize = parseFloat(await computed(page, ".tlr-hero__headline", "font-size"));

    // SETTLED — band in, image out, headline shrunk to the docked size, rest faded.
    await settle(page);
    expect(Number(await computed(page, ".tlr-hero__band", "opacity"))).toBeGreaterThan(0.9);
    expect(Number(await computed(page, ".tlr-hero__image", "opacity"))).toBeLessThan(0.1);
    expect(Number(await computed(page, ".tlr-hero__eyebrow", "opacity"))).toBeLessThan(0.05);
    expect(Number(await computed(page, ".tlr-hero__cta", "opacity"))).toBeLessThan(0.05);
    const dockedSize = parseFloat(await computed(page, ".tlr-hero__headline", "font-size"));
    expect(dockedSize).toBeLessThan(restSize);
    // The docked floor is shared with the Image Hero's title — one band, one type size.
    expect(dockedSize).toBeCloseTo(1.43 * 16, 0);
  });

  test("mobile: the code panel stacks under the copy", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/${TEXT_SLUG}`);
    const copy = await page.locator(".tlr-hero__copy").boundingBox();
    const panel = await page.locator(".tlr-hero__code").boundingBox();
    expect(copy && panel).toBeTruthy();
    // Stacked, not side by side: the panel's top is below the copy's bottom.
    expect(panel!.y).toBeGreaterThanOrEqual(copy!.y + copy!.height - 1);
  });
});

test.describe("HERO-01 — the Image Hero still behaves after the shell extraction", () => {
  // The regression risk of HERO-02 concentrated here. If extracting HeroShell broke the
  // settle, the dock, or the identity flip, these fail.
  test("rests full-bleed, then settles into the docked glass band", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/${IMAGE_SLUG}`);

    await expect(page.locator(".tlr-hero")).toBeVisible();
    // The Image Hero owns the PAGE TITLE as its h1 — the named canon exception, and the
    // difference from the Text Hero asserted above.
    await expect(page.locator("h1.tlr-hero__title")).toHaveText("Image Hero");
    await expect(page.locator("h1")).toHaveCount(1);

    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => heroProgress(page)).toBeLessThan(0.05);
    expect(Number(await computed(page, ".tlr-hero__image", "opacity"))).toBeGreaterThan(0.95);
    expect(Number(await computed(page, ".tlr-hero__band", "opacity"))).toBeLessThan(0.05);
    await expect(page.locator(".tlr-hero")).not.toHaveAttribute("data-hero-docked", /.*/);

    await settle(page);
    expect(Number(await computed(page, ".tlr-hero__band", "opacity"))).toBeGreaterThan(0.9);
    expect(Number(await computed(page, ".tlr-hero__image", "opacity"))).toBeLessThan(0.1);
    // The identity flips to a row at the dock — a threshold, not a tween, and the one
    // piece of shell state a broken extraction would most likely drop.
    await expect(page.locator(".tlr-hero")).toHaveAttribute("data-hero-docked", "");
    expect(await computed(page, ".tlr-hero__identity", "flex-direction")).toBe("row");
  });

  test("the hero owns the header region on both layouts", async ({ page }) => {
    // html[data-hero-mode] is what suppresses the live site header; it lives in the shell
    // now, so a broken extraction would show two headers at once on BOTH layouts.
    for (const slug of [IMAGE_SLUG, TEXT_SLUG]) {
      await page.goto(`/${slug}`);
      await expect(page.locator(".tlr-hero")).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("data-hero-mode", "");
      await expect(page.locator(".tlr-site-header")).toBeHidden();
    }
  });

  test("the scroll cue is clickable and lands on the content, on both layouts", async ({
    page,
  }) => {
    // pointer-events inheritance has bitten this hero family three times (nav toggle, nav
    // panel links, then the cue itself). The shell owns the cue now — assert it on both.
    await page.setViewportSize({ width: 1280, height: 800 });
    for (const slug of [IMAGE_SLUG, TEXT_SLUG]) {
      await page.goto(`/${slug}`);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.locator(".tlr-hero__scrollcue").click();
      await expect.poll(() => heroProgress(page), { timeout: 5_000 }).toBeGreaterThan(0.9);
    }
  });
});

test.describe("HERO nav on wide screens", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("the pillar nav is visible and clickable on FIRST PAINT, before any scroll", async ({
    page,
  }) => {
    // John, 2026-09-11: "in wider screens with hero config we show no navigation on
    // initial page load and I think we should." The list used to fade in from
    // `--hero-p > 0.6`, so a wide screen opened on a hero page offered no navigation at
    // all until the reader had scrolled most of a settle they had no reason to expect.
    // Below 1024 the hamburger was always there; this is that behaviour, on desktop.
    await page.goto(`/${TEXT_SLUG}`);
    await expect(page.locator(".tlr-hero")).toBeVisible();

    // At rest: the settle has not started.
    await expect.poll(() => heroProgress(page)).toBeLessThan(0.05);

    const list = page.locator(".tlr-hero .tlr-primary-nav .tlr-menu-list");
    await expect(list).toBeVisible();
    expect(Number(await computed(page, ".tlr-hero .tlr-primary-nav .tlr-menu-list", "opacity"))).toBe(1);
    // Clickable, not just painted — the old rule left it `pointer-events: none` at rest.
    expect(
      await computed(page, ".tlr-hero .tlr-primary-nav .tlr-menu-list", "pointer-events"),
    ).not.toBe("none");

    // …and it is where it will end up, so the settle does not move it.
    const before = await list.boundingBox();
    await settle(page);
    const after = await list.boundingBox();
    expect(Math.round(after!.y)).toBe(Math.round(before!.y));
    expect(Math.round(after!.x)).toBe(Math.round(before!.x));
    expect(Number(await computed(page, ".tlr-hero .tlr-primary-nav .tlr-menu-list", "opacity"))).toBe(1);
  });

  test("the hamburger stays a BELOW-desktop control — the two never both show", async ({
    page,
  }) => {
    await page.goto(`/${TEXT_SLUG}`);
    await expect(page.locator(".tlr-hero .tlr-primary-nav .tlr-menu-list")).toBeVisible();
    await expect(page.locator(".tlr-hero .tlr-nav-toggle")).toBeHidden();
  });
});

test.describe("HERO nav under reduced motion", () => {
  // `reducedMotion` is a browser-CONTEXT option, not a test-level fixture — `test.use`
  // rejects it (TS2353), which typecheck caught before this ever ran. Both cases below
  // therefore build their own context, which also keeps the pair symmetrical.

  test("a reduced-motion reader still gets navigation on a hero page", async ({ browser }) => {
    // The gap this closes: `[data-hero-mode]` hid the site header, and the static block
    // hid the hero's own pillar list (it is position:fixed with no band to sit on under
    // reduced motion) — so a reader who asked for less motion got NO nav at all.
    const ctx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      reducedMotion: "reduce",
    });
    const p = await ctx.newPage();
    try {
      await p.goto(`/${TEXT_SLUG}`);
      await expect(p.locator(".tlr-hero")).toBeVisible();

      // The ordinary site header takes the region back…
      await expect(p.locator(".tlr-site-header")).toBeVisible();
      // …and it carries real links.
      expect(await p.locator(".tlr-site-header .tlr-menu-list a").count()).toBeGreaterThan(0);

      // …while the hero's own fixed list stays out of the way — never two navs at once.
      await expect(p.locator(".tlr-hero .tlr-primary-nav .tlr-menu-list")).toBeHidden();
    } finally {
      await ctx.close();
    }
  });

  test("without reduced motion the hero still owns the region", async ({ browser }) => {
    // The complement, so the exception cannot silently become the rule.
    const ctx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      reducedMotion: "no-preference",
    });
    const p = await ctx.newPage();
    try {
      await p.goto(`/${TEXT_SLUG}`);
      await expect(p.locator(".tlr-hero")).toBeVisible();
      await expect(p.locator(".tlr-site-header")).toBeHidden();
      await expect(p.locator(".tlr-hero .tlr-primary-nav .tlr-menu-list")).toBeVisible();
    } finally {
      await ctx.close();
    }
  });
});

// BACKLOG-0148 — the Text Banner: the Text Hero's composition without the arrival.
test.describe("BACKLOG-0148 — the Text Banner", () => {
  test("renders the composition in flow under the site header — no spacer, no dock, no cue, no hero mode", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/${BANNER_SLUG}`);

    const banner = page.locator(".tlr-banner");
    await expect(banner).toBeVisible();
    // The composition, whole: the same five slots as the hero.
    await expect(banner.locator(".tlr-hero__eyebrow")).toHaveText("From the founder");
    await expect(banner.locator("h1.tlr-hero__headline")).toHaveText(HERO_TEXT.headline);
    await expect(banner.locator(".tlr-hero__body p")).toHaveCount(2);
    await expect(banner.locator("a.tlr-hero__cta")).toHaveAttribute("href", "/menu");
    await expect(banner.locator(".tlr-hero__code .e2e-panel")).toHaveText("Panel content");
    expect(await computed(page, ".e2e-panel", "color")).toBe("rgb(1, 2, 3)");
    // One h1; the page title is not rendered.
    await expect(page.locator("h1")).toHaveCount(1);
    await expect(banner).not.toContainText("Text Banner");

    // NONE of the arrival: no shell, no spacer, no band, no scroll cue, and the site header
    // is the site's own — `data-hero-mode` is absent, so nothing suppresses it.
    await expect(page.locator(".tlr-hero")).toHaveCount(0);
    await expect(page.locator(".tlr-hero__spacer, .tlr-hero__band, .tlr-hero__scrollcue")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.hasAttribute("data-hero-mode"))).toBe(false);
    await expect(page.locator("header.tlr-site-header, .tlr-site-header").first()).toBeVisible();

    // In FLOW: the band sits below the header and the body follows it — scrolling changes
    // nothing about it (no settle: the headline keeps its rest size).
    const composition = banner.locator(".tlr-banner__composition");
    expect(await composition.evaluate((el) => getComputedStyle(el).position)).toBe("static");
    const before = await computed(page, "h1.tlr-hero__headline", "font-size");
    await page.evaluate(() => window.scrollTo(0, 900));
    await page.waitForTimeout(300);
    expect(await computed(page, "h1.tlr-hero__headline", "font-size")).toBe(before);
    await expect(page.locator(".tlr-page-column").getByText("Below the hero")).toBeVisible();
  });

  test("mobile: the code panel stacks under the copy, in the band", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/${BANNER_SLUG}`);
    const copy = await page.locator(".tlr-banner .tlr-hero__copy").boundingBox();
    const code = await page.locator(".tlr-banner .tlr-hero__code").boundingBox();
    expect(code!.y).toBeGreaterThanOrEqual(copy!.y + copy!.height - 1);
    expect(code!.x + code!.width).toBeLessThanOrEqual(390);
  });
});
