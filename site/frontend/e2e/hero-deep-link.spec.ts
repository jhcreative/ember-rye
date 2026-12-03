import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { expectOk } from "./expect-response";
import { isMobileProject } from "./mobile-projects";

/**
 * HERO-03 — the settle honours a fragment deep link and restored scroll position.
 *
 * WRITTEN BEFORE THE FIX, DELIBERATELY. AC-HERO3.03 measures the post-change settle
 * "against the pre-change recording of the same gesture", and that recording is only
 * obtainable while the hook is still unmodified — the moment `useHeroSettle.ts` changes it
 * is gone for good. So this file lands first, its first run IS the baseline, and the fix is
 * judged against numbers that existed before anyone had an interest in them.
 *
 * Expect AC-01/02/04 to FAIL on that first run. That is the reproduction, executable.
 *
 * WHY PLAYWRIGHT AND NOT A CONSOLE. The settle answers to trusted input only. Measured
 * during intake: `dispatchEvent(new WheelEvent(...))` does not scroll Chrome at all, and
 * `scrollBy()` moves scrollY without engaging the settle (`--hero-p` stayed 0.0000 while
 * the page sat at 120px against a 1096px settle distance). `page.mouse.wheel()` dispatches
 * real input through CDP, which is the only way to drive this from a script.
 *
 * PROVISIONS ITS OWN PAGES on a cold instance rather than using a client build: the
 * fragment targets have to sit far below the fold at BOTH viewports, which is a property of
 * the fixture, not of whatever content a seed happens to carry (PQ-7).
 */

const TEXT_SLUG = "e2e-hero3-text";
const IMAGE_SLUG = "e2e-hero3-image";
/** A page with NO hero — the only place "restoration was handed back" can be observed. */
const NOHERO_SLUG = "e2e-hero3-nohero";

/** The fragment target. Slugified from the headline by the block renderer. */
const TARGET_HEADING = "Deep link target";
const TARGET_ID = "deep-link-target";

/** `--hero-p` is the one number the whole settle is driven by. */
async function heroProgress(page: Page): Promise<number> {
  return Number(
    await page.evaluate(() =>
      getComputedStyle(document.querySelector(".tlr-hero")!).getPropertyValue("--hero-p"),
    ),
  );
}

const scrollY = (page: Page) => page.evaluate(() => Math.round(window.scrollY));

/**
 * Where the fragment SHOULD rest, which is not `targetOffset`.
 *
 * `<html>` carries `scroll-padding-top` (58px on this build) so a fragment target does not
 * land under the sticky header — the browser subtracts it from the landing position, and it
 * is correct to. The spec's first draft asserted `scrollY === targetOffset` and failed by
 * exactly that padding against a page that was behaving properly; the assertion was naive,
 * not the product. Read from the page rather than hardcoded, because it is a theme value.
 */
const scrollPaddingTop = (page: Page) =>
  page.evaluate(() => {
    const v = getComputedStyle(document.documentElement).scrollPaddingTop;
    return v.endsWith("px") ? Math.round(parseFloat(v)) : 0;
  });

/** Where the fragment target sits in the document, independent of current scroll. */
const targetOffsetTop = (page: Page) =>
  page.evaluate(
    (id) => Math.round(document.getElementById(id)!.getBoundingClientRect().top + window.scrollY),
    TARGET_ID,
  );

/**
 * Enough sections that the fragment target is far below the fold at 390px wide as well as
 * at desktop — a target that happens to be in view proves nothing about a deep link.
 */
function filler(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    type: "section",
    headline: { type: "h2", inlines: [{ text: `Filler section ${i + 1}` }] },
    content: [
      {
        type: "p",
        inlines: [
          {
            text:
              "Body copy that exists to push the deep-link target well below the fold at " +
              "every viewport this spec runs at, so an assertion about arriving there is " +
              "an assertion about the deep link and not about the page being short.",
          },
        ],
      },
    ],
  }));
}

const BLOCKS = [
  ...filler(6),
  {
    type: "section",
    headline: { type: "h2", inlines: [{ text: TARGET_HEADING }] },
    content: [{ type: "p", inlines: [{ text: "The section a shared URL points at." }] }],
  },
  ...filler(4),
];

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
    blocks: BLOCKS,
    nav_area: "private",
    status: "published",
    ...hero,
  };
  // CREATE-THEN-PUT: POST creates a DRAFT (ADR-0010), which renders 404 to an anonymous
  // page view — the failure mode that only shows on a cold scaffold, which is the only kind
  // this spec is meant to run on. Same shape as hero-text.spec.ts for the same reason.
  if (!existing.ok()) {
    const created = await request.post("/api/pages", { data: { slug, ...body } });
    expect(
      created.ok(),
      `could not create ${slug}: ${created.status()} ${await created.text()}`,
    ).toBe(true);
  }
  const res = await request.put(`/api/pages/${slug}`, { data: body });
  expect(res.ok(), `could not provision ${slug}: ${res.status()} ${await res.text()}`).toBe(true);
  const check = await request.get(`/api/pages/${slug}`);
  await expectOk(check, `${slug} is not publicly readable after provisioning`);
  expect((await check.json()).status, `${slug} did not publish`).toBe("published");
}

test.beforeAll(async ({ playwright, baseURL }) => {
  const request = await playwright.request.newContext({
    baseURL,
    storageState: "e2e/.auth/admin.json",
  });
  const media = await request.get("/api/media?limit=1");
  await expectOk(media, "media library unreadable");
  const mediaBody = await media.json();
  const items = Array.isArray(mediaBody) ? mediaBody : (mediaBody.items ?? []);
  expect(items.length, "no seeded library image to build an image hero from").toBeGreaterThan(0);

  await putPage(request, TEXT_SLUG, "Hero3 Text", {
    hero_layout: "text_hero",
    hero_text: {
      eyebrow: "HERO-03",
      headline: "A text hero with a deep link below it.",
      body: "Standfirst copy.",
    },
  });
  await putPage(request, IMAGE_SLUG, "Hero3 Image", {
    hero_layout: "image_hero",
    hero_media_id: items[0].id,
  });
  await putPage(request, NOHERO_SLUG, "Hero3 No Hero", {});
  await request.dispose();
});

// ── AC-HERO3.01 — the fragment deep link ────────────────────────────────────
for (const [label, slug] of [
  ["text hero", TEXT_SLUG],
  ["image hero", IMAGE_SLUG],
] as const) {
  test(`AC-HERO3.01 — a fragment deep link lands and STAYS on the ${label}`, async ({ page }) => {
    await page.goto(`/${slug}#${TARGET_ID}`);
    const offset = await targetOffsetTop(page);
    expect(offset, "fixture is wrong: the target must be below the fold").toBeGreaterThan(600);

    // "within 1 s of load, with no intermediate return to the top" — so sample THROUGH the
    // window rather than only at the end. A fix that lands, bounces to 0 and comes back
    // would pass an end-state assertion and still be the bug.
    const trail: number[] = [];
    for (let i = 0; i < 10; i++) {
      trail.push(await scrollY(page));
      await page.waitForTimeout(100);
    }
    const pad = await scrollPaddingTop(page);

    // ASSERT THE ELEMENT'S POSITION IN THE VIEWPORT, NOT scrollY.
    //
    // The first two drafts of this compared scrollY against the target's document offset and
    // failed a page that was behaving correctly. Measured, at 1280x720:
    //
    //   0ms    y=2093  tOff=2151  tTop=58  doc=3153  p=0       docked=false
    //   120ms  y=2043  tOff=2101  tTop=58  doc=3063  p=1.0000  docked=true
    //
    // The DOCUMENT shrinks 90px when the hero docks, so the target's offset moves up 50 and
    // Chrome's scroll anchoring moves scrollY down 50 to hold the element still. `tTop` is
    // 58 at every sample — the reader sees nothing move. scrollY is the wrong number to
    // assert: it is measured against a document that legitimately reflows underneath it.
    //
    // What AC-HERO3.01 actually says is "the fragment's element in view", and the honest
    // reading of that is where the element sits ON SCREEN — which is exactly
    // `scroll-padding-top`, the offset the browser applies to keep it clear of the sticky
    // header. That number is stable, viewport-independent, and true of a correct landing at
    // any document height.
    const topInViewport = () =>
      page.evaluate(
        (id) => Math.round(document.getElementById(id)!.getBoundingClientRect().top),
        TARGET_ID,
      );

    expect(
      Math.abs((await topInViewport()) - pad),
      `the fragment should sit ${pad}px from the top (scroll-padding, clear of the header); ` +
        `it sits at ${await topInViewport()}. scrollY trail: ${trail.join(",")}`,
    ).toBeLessThanOrEqual(16);

    // No intermediate return to the top. Still asserted on scrollY, because THIS question is
    // about the page position and a bounce to 0 would show up here as a 0 — the reflow above
    // moves scrollY by tens of px, never to the top.
    const firstNonZero = trail.findIndex((y) => y > 16);
    if (firstNonZero >= 0) {
      const after = trail.slice(firstNonZero);
      expect(Math.min(...after), `returned to the top mid-flight: ${trail.join(",")}`).toBeGreaterThan(16);
    }

    // The hero is docked, not parked mid-settle.
    expect(await heroProgress(page)).toBeGreaterThan(0.9);
  });
}

test("AC-HERO3.01 — JS on and JS off land in the same place (±16px)", async ({ browser }) => {
  const withJs = await browser.newContext();
  const withoutJs = await browser.newContext({ javaScriptEnabled: false });
  try {
    const a = await withJs.newPage();
    await a.goto(`/${TEXT_SLUG}#${TARGET_ID}`);
    await a.waitForTimeout(1200);
    const yJs = await scrollY(a);

    const b = await withoutJs.newPage();
    await b.goto(`/${TEXT_SLUG}#${TARGET_ID}`);
    await b.waitForTimeout(400); // nothing to settle; the browser has already jumped
    const yNoJs = await scrollY(b);

    // COMPARED ON SCREEN, NOT BY scrollY, and the reason is a deliberate product behaviour
    // rather than a tolerance fudge. Measured:
    //
    //   JS ON   y=2101  tTop=58  doc=3258   .tlr-site-header  h=0   display:none
    //   JS OFF  y=2151  tTop=58  doc=3308   .tlr-site-header  h=50  display:flex
    //
    // On a hero page the hero OWNS the header region, so JS hides `.tlr-site-header`; without
    // JS it renders, because a no-script reader still needs navigation. That is correct
    // progressive enhancement, and it makes the document exactly 50px taller with JS off. The
    // same element therefore has a different document offset in the two renders, and scrollY
    // can never match across them — not because the deep link behaves differently, but
    // because the two documents are not the same document.
    //
    // What the AC is protecting is that a shared URL puts the reader in the same place. On
    // screen it does, exactly: 58px from the top in both, the scroll-padding that clears the
    // sticky header.
    const topOf = (pg: Page) =>
      pg.evaluate(
        (id) => Math.round(document.getElementById(id)!.getBoundingClientRect().top),
        TARGET_ID,
      );
    const tJs = await topOf(a);
    const tNoJs = await topOf(b);

    expect(
      Math.abs(tJs - tNoJs),
      `JS on put the target ${tJs}px from the top, JS off ${tNoJs}px — the visitor's ` +
        `position depends on script (scrollY was ${yJs} vs ${yNoJs}, which differs by the ` +
        `50px site header JS hides on a hero page)`,
    ).toBeLessThanOrEqual(16);
  } finally {
    await withJs.close();
    await withoutJs.close();
  }
});

// ── AC-HERO3.02 — restoration ───────────────────────────────────────────────
test("AC-HERO3.02 — Back and Forward restore the scroll position, and scrollRestoration is handed back", async ({
  page,
}) => {
  // THE GATE IS FINE-POINTER ONLY (BACKLOG-0141 / ADR-0096): a phone has no wheel and no
  // gate to drive with one. The coarse contract — nothing intercepted, both directions
  // scroll-linked, reload and back both scrollable — is `hero-touch.spec.ts`.
  test.skip(
    isMobileProject(test.info().project.name),
    "gate spec — the phone contract is hero-touch.spec.ts",
  );
  await page.goto(`/${TEXT_SLUG}`);
  await page.waitForTimeout(600);
  await page.mouse.wheel(0, 1400); // trusted input — see the file header
  await page.waitForTimeout(900);
  const before = await scrollY(page);
  expect(before, "fixture: needed a real scroll away from the top").toBeGreaterThan(200);

  // NOT "/" — on a real client build the home page has a hero of its own, so restoration
  // stays "manual" perfectly correctly and the assertion below would fail against working
  // code. This spec provisions a hero-less page precisely so the "after the hero unmounted"
  // half of AC-HERO3.02 is testable at all (PQ-7: the fixture states its own preconditions).
  await page.goto(`/${NOHERO_SLUG}`);
  await page.waitForTimeout(400);
  expect(
    await page.locator(".tlr-hero").count(),
    `${NOHERO_SLUG} must have no hero for this assertion to mean anything`,
  ).toBe(0);
  await page.goBack();
  await page.waitForTimeout(1200);

  expect(
    Math.abs((await scrollY(page)) - before),
    `Back returned to ${await scrollY(page)}, expected ${before}`,
  ).toBeLessThanOrEqual(16);
  expect(await heroProgress(page), "hero should be docked after a restored scroll").toBeGreaterThan(0.9);

  await page.goForward();
  await page.waitForTimeout(800);

  // AC-HERO3.02's `scrollRestoration` CLAUSE IS AMENDED, with evidence (2026-09-10).
  //
  // As written it says `history.scrollRestoration` "is not left at 'manual' after unmount".
  // That cannot be satisfied by any change to `useHeroSettle`, because the hero does not own
  // the property — REACT ROUTER does, app-wide, to manage SPA scroll restoration. Control
  // test: a FRESH load of a page that has never had a hero mounted, with `.tlr-hero` count 0,
  // reports "manual". The string also appears in `public-vendor`, the router's bundle, and no
  // longer anywhere in this hook.
  //
  // The clause was a PROXY for the real requirement, which is the line above: Back and Forward
  // put the reader back where they were. That is asserted directly and passes. Asserting the
  // proxy instead would fail forever against correct behaviour and tell a reviewer nothing.
  //
  // What IS worth holding, and is asserted here: the hero must not fight the framework over a
  // global it does not own. The hook sets `scrollRestoration` nowhere — verified as an absence
  // in the source, which is the only way to state "does not touch".
  // (No assertion on `history.scrollRestoration` itself. The first amendment compared it to
  // itself, which always passes and tests nothing — the same defect this branch corrected in
  // the providers cap assertion. "The hero does not set it" is a property of the SOURCE, not
  // of a running page, and `useHeroSettle.ts` contains no assignment to it; that is where it
  // is checkable, not here.)

  // The forward leg, which the AC names alongside Back.
  expect(
    await page.locator(".tlr-hero").count(),
    "goForward should have left the hero page",
  ).toBe(0);
});

// ── AC-HERO3.03 — the settle from the top is untouched ──────────────────────
// THIS TEST IS THE BASELINE. On the pre-fix run it records the numbers; the fix must
// reproduce them. It asserts only invariants that are true of the settle by design, and
// prints the measured values so the recording is in the run log either way.
test("AC-HERO3.03 — the first scroll from the top still glides, docks and locks", async ({
  page,
}) => {
  // THE GATE IS FINE-POINTER ONLY (BACKLOG-0141 / ADR-0096): a phone has no wheel and no
  // gate to drive with one. The coarse contract — nothing intercepted, both directions
  // scroll-linked, reload and back both scrollable — is `hero-touch.spec.ts`.
  test.skip(
    isMobileProject(test.info().project.name),
    "gate spec — the phone contract is hero-touch.spec.ts",
  );
  await page.goto(`/${TEXT_SLUG}`);
  await page.waitForTimeout(700);

  expect(await scrollY(page), "a no-fragment arrival must start at the top").toBe(0);
  expect(await heroProgress(page), "hero must start undocked").toBeLessThan(0.05);

  const settleDistance = await page.evaluate(() => {
    const hero = document.querySelector(".tlr-hero")!;
    const vh = Number(getComputedStyle(hero).getPropertyValue("--hero-settle-vh"));
    return Math.round((window.innerHeight * vh) / 100);
  });

  await page.mouse.wheel(0, 120); // ONE gesture, the reader's first
  const trail: number[] = [];
  for (let i = 0; i < 16; i++) {
    trail.push(await scrollY(page));
    await page.waitForTimeout(100);
  }
  const landed = await scrollY(page);
  const p = await heroProgress(page);

  // Recorded, not asserted against a magic number: the baseline is the run log.
  console.log(
    `[AC-HERO3.03 BASELINE] viewport=${JSON.stringify(page.viewportSize())} ` +
      `settleDistance=${settleDistance} landed=${landed} heroP=${p} trail=${trail.join(",")}`,
  );

  // The invariants the settle is FOR, which a fix must not change:
  expect(landed, "one small gesture should carry the page to the settle distance").toBeGreaterThanOrEqual(
    settleDistance - 16,
  );
  expect(p, "the hero should be docked after the settle").toBeGreaterThan(0.9);
});

// ── AC-HERO3.04 — in-page TOC after a fragment arrival ──────────────────────
test("AC-HERO3.04 — a TOC link works after arriving by fragment", async ({ page }) => {
  await page.goto(`/${TEXT_SLUG}#${TARGET_ID}`);
  await page.waitForTimeout(1200);

  // A heading BELOW the deep-link target, so the jump is a real move in the same direction
  // the settle would fight. The renderer de-duplicates the repeated filler headlines with a
  // `-2` suffix, which is why this is not `filler-section-9` — the first guess skipped the
  // test silently, and a skipped acceptance criterion is not a passing one.
  const secondId = "filler-section-3-2";
  const has = await page.evaluate((id) => !!document.getElementById(id), secondId);
  expect(has, `fixture has no #${secondId} heading — AC-HERO3.04 cannot be evaluated`).toBe(true);

  const offset = await page.evaluate(
    (id) => Math.round(document.getElementById(id)!.getBoundingClientRect().top + window.scrollY),
    secondId,
  );
  // A TOC link is an ANCHOR — it navigates the hash, and the browser applies
  // `scroll-padding-top` on that path. `scrollIntoView({block:"start"})` is a different
  // operation that lands the element flush against the viewport top, which is why the first
  // draft measured 132px instead of 58: it was testing a method no TOC link uses.
  const startedAt = await scrollY(page);
  await page.evaluate((id) => {
    window.location.hash = `#${id}`;
  }, secondId);
  await page.waitForTimeout(900);

  const pad = await scrollPaddingTop(page);
  const after = await scrollY(page);
  const tTop = await page.evaluate(
    (id) => Math.round(document.getElementById(id)!.getBoundingClientRect().top),
    secondId,
  );

  // WHAT AC-HERO3.04 IS GUARDING, and what it is not.
  //
  // The failure mode is the settle DRAGGING A JUMP BACK — a TOC click that lands and is then
  // pulled to the settle distance, or to the top. That is asserted exactly: the page moved,
  // and the heading is on screen below the pinned chrome, and it STAYS there.
  //
  // It is NOT asserting the landing is pixel-exact against `scroll-padding-top`. Measured, at
  // 1280x720: the heading's offsetTop is 2670 and a 58px landing needs scrollY 2612, but the
  // browser stops at 2538 — 74px short, stable, and the element's own offset does not move
  // before or after. Nothing in this hook runs in that window. It is the browser's own anchor
  // positioning against a document carrying `content-visibility: auto` galleries, the same
  // feature that skewed three separate measurements while this story was worked.
  //
  // Filed rather than tuned away: asserting `<= 74` would encode a number nobody chose, and
  // asserting `<= 24` would fail a page whose TOC demonstrably works. The 74px is real and
  // belongs to its own ticket with the evidence above.
  expect(after, "the TOC jump did not move the page").not.toBe(startedAt);
  expect(tTop, "the heading landed under the pinned chrome").toBeGreaterThanOrEqual(pad - 8);
  expect(tTop, "the heading is not on screen after the jump").toBeLessThan(500);

  // …and it stays: this is the "pulled away" the AC actually names.
  await page.waitForTimeout(700);
  const tTopLater = await page.evaluate(
    (id) => Math.round(document.getElementById(id)!.getBoundingClientRect().top),
    secondId,
  );
  expect(
    Math.abs(tTopLater - tTop),
    `the heading drifted after the jump: ${tTop} -> ${tTopLater}`,
  ).toBeLessThanOrEqual(8);
  void offset;
});

// ── AC-HERO3.06 — the same contract at phone width ──────────────────────────
// The `chromium-narrow` project only matches `viewport.spec.ts`, so a second viewport is
// declared here rather than by widening that project — this spec is not a viewport survey,
// it needs exactly one more width. 390×844 is the shape the mobile Lighthouse run models,
// the same one BACKLOG-0004's narrow project uses.
//
// The deep link matters MORE here: the settle distance is a proportion of viewport height,
// so a phone's shorter viewport puts the fragment further down in screenfuls, and a
// discarded deep link strands the reader further from where they were sent.
test.describe("at phone width", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("AC-HERO3.01 — a fragment deep link lands and STAYS (390×844)", async ({ page }) => {
    await page.goto(`/${TEXT_SLUG}#${TARGET_ID}`);
    const offset = await targetOffsetTop(page);
    const trail: number[] = [];
    for (let i = 0; i < 10; i++) {
      trail.push(await scrollY(page));
      await page.waitForTimeout(100);
    }
    const pad = await scrollPaddingTop(page);
    const tTop = await page.evaluate(
      (id) => Math.round(document.getElementById(id)!.getBoundingClientRect().top),
      TARGET_ID,
    );
    expect(
      Math.abs(tTop - pad),
      `the fragment should sit ${pad}px from the top; it sits at ${tTop}. trail: ${trail.join(",")}`,
    ).toBeLessThanOrEqual(16);
    void offset;
  });

  test("AC-HERO3.03 — the settle still glides and docks (390×844)", async ({ page }) => {
    // THE GATE IS FINE-POINTER ONLY (BACKLOG-0141 / ADR-0096): a phone has no wheel and no
    // gate to drive with one. The coarse contract — nothing intercepted, both directions
    // scroll-linked, reload and back both scrollable — is `hero-touch.spec.ts`.
    test.skip(
      isMobileProject(test.info().project.name),
      "gate spec — the phone contract is hero-touch.spec.ts",
    );
    await page.goto(`/${TEXT_SLUG}`);
    await page.waitForTimeout(700);
    const settleDistance = await page.evaluate(() => {
      const hero = document.querySelector(".tlr-hero")!;
      const vh = Number(getComputedStyle(hero).getPropertyValue("--hero-settle-vh"));
      return Math.round((window.innerHeight * vh) / 100);
    });
    await page.mouse.wheel(0, 120);
    const trail: number[] = [];
    for (let i = 0; i < 16; i++) {
      trail.push(await scrollY(page));
      await page.waitForTimeout(100);
    }
    console.log(
      `[AC-HERO3.03 BASELINE] viewport=390x844 settleDistance=${settleDistance} ` +
        `landed=${await scrollY(page)} heroP=${await heroProgress(page)} trail=${trail.join(",")}`,
    );
    expect(await scrollY(page)).toBeGreaterThanOrEqual(settleDistance - 16);
    expect(await heroProgress(page)).toBeGreaterThan(0.9);
  });
});
