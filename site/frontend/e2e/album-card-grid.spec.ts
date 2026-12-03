import { expect, test, type Page } from "@playwright/test";
import { expectNoSeriousA11yViolations } from "./axe";
import { trackConsoleErrors } from "./console";

// ALBUM-03 — PP-14 instance e2e (Jen). Contract:
// docs/testing/2026-07-24-ALBUM-03-test-contract.md §3.
//
// The vitest suites (pillar-slot.test.ts, pillar-jsonld.test.ts) prove the emitter's
// pure string output exhaustively. THIS spec exists for the two things a unit suite
// structurally cannot see:
//
//   1. E2E-2 — whether the cover URL actually returns a CROPPED image. The backend
//      serves the 4:3 crop ONLY for w ∈ {400, 900}; any other width falls through and
//      returns a **200 with an UNCROPPED image** — no 400, no error, nothing to catch.
//      Asserting `src` contains `ar=4x3` therefore proves the REQUEST and says nothing
//      about the RESPONSE. Only the decoded pixel ratio catches it, and only a real
//      browser decodes. This is the single defect a green unit suite AND a clean
//      four-axis review would both ship.
//   2. E2E-6 — keyboard operability and focus order. `e2e/axe.ts` states in its own
//      header that axe does NOT cover these; they need a real focus trace.
//
// Video ON: the grid composition is the evidence.
test.use({ video: "on" });

const EMAIL = process.env.E2E_ADMIN_EMAIL ?? "create@johnhiemstra.com";
const PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? "Password1234!";

// The album pillar + its four children come from `e2e/fixtures.setup.ts`, which walks
// every ALBUM-02 cover rung (thumbnail → hero → gallery → none). It is a FIXTURE, not
// seed data, so this spec is hermetic: it passes against a cold scaffold, which per PP-14
// is the gate that matters. It used to point at the showcase seed's `our-story`, which CI
// never runs — so the whole file had to skip on CI, which is coverage theatre. The
// fixture became possible once the media-storage blocker was fixed (uploads now take the
// same named-volume path locally, in CI, and in production).
//
// Override to eyeball a showcase-seeded instance: E2E_ALBUM_PILLAR=our-story
const PILLAR = process.env.E2E_ALBUM_PILLAR ?? "album-fixture";
const COVERED = Number(process.env.E2E_ALBUM_COVERED ?? 3); // rungs 1–3
const BARE = Number(process.env.E2E_ALBUM_BARE ?? 1); // rung 4 — typographic cover

// Known-benign framework navigation noise (NOT album code): React Router's lazy
// route-manifest prefetch can intermittently fail its background fetch during a
// multi-navigation run. Same filter the hero-layout / BLOCKS-08 specs use.
//
// React #418 (hydration mismatch) is deliberately NOT filtered. It was a real sitewide
// defect that fired on every page load, and it is fixed on develop by HYDRATE-01 — which
// found the same ToastProvider portal-during-hydration cause this branch found
// independently, plus a second, stacked one this branch never saw: browsers blank the
// `nonce` attribute after parsing, so React compares it, sees "", and calls that a
// mismatch too (fixed with suppressHydrationWarning, without touching the nonce itself —
// it is the XSS control, T-T1). So this spec genuinely asserts a clean console.
// Do not add a #418 clause here; a hydration error is a defect, not noise.

// NO login helper here on purpose. `playwright.config.ts` gives the `chromium` project
// `storageState: e2e/.auth/admin.json`, produced once by `e2e/auth.setup.ts` — so every
// test in this file is ALREADY authenticated. A per-test login would not merely be
// redundant, it would fail: `/login` redirects an authenticated session straight to
// /workbench, so `#email` never appears and the fill times out. (Persisting one session
// is also what stops a multi-test file tripping the 5/60s login_limiter.)
//
// Being authenticated does NOT change what the public pages render here: draft visibility
// keys on an explicit `?preview=1`, never on cookie presence (render-page.server.ts), so
// the card grid these specs assert on is the published one.

/**
 * Make every cover fetch DETERMINISTICALLY, instead of depending on a scroll.
 *
 * The covers ship `loading="lazy"` (correct for the product — BP-3). For a test that
 * asserts "every cover decoded", lazy loading is a trap: an image below the lazy
 * threshold may never fetch, so a predicate demanding ALL of them can never become true
 * and the wait burns its full timeout. Scrolling to the bottom *usually* triggers them,
 * which is worse than either extreme — it works warm and fails cold, i.e. it flakes.
 *
 * Flipping `loading` to eager on the parsed elements forces the fetch immediately and
 * removes the scroll/viewport/threshold race entirely. This changes only how the TEST
 * drives the page; the shipped markup is untouched, and E2E-1 still asserts the real
 * `loading="lazy"` attribute is what we serve.
 */
async function forceCoversToLoad(page: Page) {
  await page.evaluate(() => {
    for (const i of document.querySelectorAll<HTMLImageElement>(".tlr-page-card-img")) {
      i.loading = "eager";
      // Re-assigning src kicks a fetch for any image the lazy pass already skipped.
      if (!i.complete) i.src = i.src;
    }
  });
}

// Cold-start warm-up. The backend GENERATES each 4:3 crop on its first request and caches
// it; on a freshly scaffolded instance the first pillar load therefore pays image
// processing for every cover at once, while the SSR frontend is also cold. Measured on
// `albumtruth`: 51s for the suite cold vs ~4s warm, with three specs failing on the cold
// run and the same three passing immediately after. That is a HARNESS cold-start, not a
// product defect — but an unwarmed suite is a flaky suite, and a flaky test is a data
// integrity problem (PQ-7). So: pay the warm-up once, explicitly, before any assertion.
test.beforeAll(async ({ browser }) => {
  // The hook's OWN timeout, not the wait timeouts below. Playwright caps every hook at
  // the config's `timeout` (30s) regardless of what the awaits inside ask for, and a
  // hook timeout is NOT catchable — it aborts the whole file ("N did not run"). Raising
  // it here is what makes the try/catch meaningful at all.
  test.setTimeout(180_000);
  const page = await browser.newPage();
  try {
    await page.goto(`/${PILLAR}`, { timeout: 60000 });
    await forceCoversToLoad(page);
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll<HTMLImageElement>(".tlr-page-card-img")].every(
          (i) => i.complete && i.naturalWidth > 0,
        ),
      undefined,
      { timeout: 60000 },
    );
  } catch {
    // Best-effort in FULL. A warm-up that throws would fail EVERY spec in this file for a
    // reason unrelated to the behaviour under test — which is exactly what happened on
    // 2026-07-25 when `locator.scrollIntoViewIfNeeded()` here threw "Element is not
    // attached to the DOM" and took the suite with it. Each spec still does its own hard
    // wait, so a failed warm-up costs latency, never correctness.
  } finally {
    await page.close();
  }
});

/**
 * Load the pillar and kick the covers' fetches. Does NOT block on decode.
 *
 * Only E2E-2 actually needs decoded pixels; the a11y scan, the keyboard trace, the SSR
 * check, the reflow check and the JSON-LD check all work on markup alone. Making every
 * spec wait for full decode put a slow, cold-sensitive precondition in front of eight
 * tests that do not care about it — and on a cold instance that precondition, not the
 * behaviour under test, is what failed. Wait for what the assertion needs, nothing more.
 */
async function openPillar(page: Page) {
  await page.goto(`/${PILLAR}`);
  await expect(page.locator(".tlr-page-card-grid")).toBeVisible();
  await forceCoversToLoad(page);
}

/**
 * The strict decode gate — for the one spec that reads pixel dimensions (E2E-2).
 *
 * A cover that is merely IN THE DOM proves nothing about the crop; only decoded
 * `naturalWidth`/`naturalHeight` does. This is also the trap that made a manual browser
 * check look like a broken render on 2026-07-25 — the images were fine, the capture was
 * early. `forceCoversToLoad` (not a scroll) is what makes the fetch deterministic.
 */
async function waitForCoversDecoded(page: Page) {
  await forceCoversToLoad(page);
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll<HTMLImageElement>(".tlr-page-card-img")].every(
        (i) => i.complete && i.naturalWidth > 0,
      ),
    undefined,
    // Generous: a cold crop generation is CPU-bound and serialised across covers.
    { timeout: 90_000 },
  );
}

// A FRESHLY SCAFFOLDED instance generates every 4:3 crop on first request, and that is
// the only way CI ever runs this (scaffold-e2e-react scaffolds, brings docker up, then
// runs Playwright — always cold). The config's 30s default is sized for a warm instance
// and made this file fail 100% cold while passing 100% warm; measured cold decode alone
// exceeded 30s. Raise the ceiling for this file only — it does not slow a warm run,
// where every spec finishes in well under a second.
test.describe.configure({ timeout: 120_000 });

test.describe("ALBUM-03 · pillar card grid (album index)", () => {
  // Deliberately NO conditional skip. An earlier revision skipped when the album pillar
  // was missing, because the spec depended on the showcase seed that CI does not run.
  // The pillar is now a hermetic fixture (`e2e/fixtures.setup.ts`), so its absence is a
  // DEFECT — in the fixture or in page creation — and must fail loudly. A skip here would
  // report green while testing nothing, which is worse than red (PQ-5).

  test("E2E-1: the grid renders one card per child, in both cover forms", async ({ page }) => {
    const errors = trackConsoleErrors(page);
    await openPillar(page);

    // Every child is present as a card — a coverless child is NEVER omitted.
    await expect(page.locator(".tlr-page-card")).toHaveCount(COVERED + BARE);
    await expect(page.locator(".tlr-page-card-img")).toHaveCount(COVERED);
    await expect(page.locator(".tlr-page-card-cover-type")).toHaveCount(BARE);

    // Constant form: EVERY card has the 4:3 media block, covered or not.
    await expect(page.locator(".tlr-page-card-media")).toHaveCount(COVERED + BARE);
    // …and no card renders a broken or empty image.
    expect(await page.locator('.tlr-page-card-img[src=""]').count()).toBe(0);

    // The SHIPPED markup still lazy-loads its covers (BP-3). Asserted against the
    // server-rendered HTML, not the live DOM, because `forceCoversToLoad` deliberately
    // flips that attribute in the browser — checking the DOM here would assert the
    // test's own mutation and quietly stop protecting the product behaviour.
    const served = await (await page.request.get(`/${PILLAR}`)).text();
    expect(served).toContain('loading="lazy"');

    // E2E-7 — console stays clean (see e2e/console.ts for what is filtered, and why).
    expect(errors).toEqual([]);
  });

  // ── THE load-bearing test ───────────────────────────────────────────────────
  test("E2E-2: every cover is served 200 AND is actually cropped to 4:3", async ({ page }) => {
    const responses = new Map<string, number>();
    page.on("response", (r) => {
      if (r.url().includes("/api/media/")) responses.set(r.url(), r.status());
    });
    await openPillar(page);
    await waitForCoversDecoded(page); // the ONLY spec that needs decoded pixels

    const covers = await page.locator(".tlr-page-card-img").evaluateAll((imgs) =>
      (imgs as HTMLImageElement[]).map((i) => ({
        src: i.currentSrc || i.src,
        w: i.naturalWidth,
        h: i.naturalHeight,
      })),
    );
    expect(covers.length).toBe(COVERED);

    for (const c of covers) {
      // Served, not 404 — a crop miss would otherwise show as a silently blank card.
      expect(responses.get(c.src), `no 200 for ${c.src}`).toBe(200);
      // The DECODED aspect ratio. 4:3 = 1.333. A width outside the {400,900} allowlist
      // returns an uncropped 200 whose ratio is the SOURCE's, not 1.333 — this is the
      // assertion that catches it, and nothing cheaper does.
      expect(c.w / c.h, `${c.src} is not 4:3 (${c.w}x${c.h})`).toBeCloseTo(4 / 3, 2);
    }
  });

  test("E2E-3: a card is one link that navigates to its child page", async ({ page }) => {
    await openPillar(page);
    const first = page.locator(".tlr-page-card").first();
    // One anchor per card — the WHOLE card is the target (PQ-10), not a title-only link.
    await expect(first.locator("a")).toHaveCount(1);
    const href = await first.locator("a").getAttribute("href");
    expect(href).toMatch(new RegExp(`^/${PILLAR}/[^/]+$`));
    await first.locator("a").click();
    await expect(page).toHaveURL(new RegExp(`${href}$`));
    // The child actually resolved — not a 404 view.
    await expect(page.locator("h1, .tlr-hero")).toBeVisible();
  });

  test("E2E-4: the fallback ladder is live — a covered child resolves a real cover", async ({ page }) => {
    await openPillar(page);
    // The seed's four children exercise thumbnail → hero → gallery → none. Proving
    // three DISTINCT covers resolved end-to-end proves the ladder is wired, not just
    // that one authored thumbnail rendered.
    const srcs = await page
      .locator(".tlr-page-card-img")
      .evaluateAll((imgs) => (imgs as HTMLImageElement[]).map((i) => i.getAttribute("src") ?? ""));
    expect(new Set(srcs).size).toBe(COVERED);
    for (const s of srcs) expect(s).toContain("/api/media/");
  });

  test("E2E-5: the grid has no serious WCAG 2.1 AA violations", async ({ page }) => {
    await openPillar(page);
    await expectNoSeriousA11yViolations(page, undefined, { publicPage: true });
  });

  test("E2E-6: keyboard — one stop per card, in order, with a visible focus ring", async ({ page }) => {
    await openPillar(page);
    const hrefs = await page
      .locator(".tlr-page-card a")
      .evaluateAll((els) => els.map((e) => e.getAttribute("href") ?? ""));

    // Walk the document with Tab until the first card link takes focus, then assert the
    // NEXT stops are the remaining cards in order — exactly one stop each. axe cannot
    // see any of this (e2e/axe.ts says so in its own header).
    const seen: string[] = [];
    for (let i = 0; i < 120 && seen.length < hrefs.length; i++) {
      await page.keyboard.press("Tab");
      const cur = await page.evaluate(() => {
        const a = document.activeElement;
        return a?.closest(".tlr-page-card") ? a.getAttribute("href") : null;
      });
      if (cur) seen.push(cur);
      else if (seen.length) break; // focus left the grid before covering every card
    }
    expect(seen).toEqual(hrefs);

    // The focused card link must be visibly indicated, not focus-invisible.
    const ring = await page.evaluate(() => {
      const a = document.querySelector<HTMLAnchorElement>(".tlr-page-card a");
      a?.focus();
      const s = getComputedStyle(a!);
      const card = getComputedStyle(a!.closest(".tlr-page-card")!);
      return { outline: s.outlineStyle, width: s.outlineWidth, bg: card.backgroundColor };
    });
    expect(ring.outline !== "none" || parseFloat(ring.width) > 0).toBe(true);
  });

  test("E2E-8: the grid is server-rendered — no client fetch for children", async ({ page }) => {
    const apiCalls: string[] = [];
    page.on("request", (r) => {
      if (/\/api\/pages/.test(r.url())) apiCalls.push(r.url());
    });
    await page.goto(`/${PILLAR}`);
    await expect(page.locator(".tlr-page-card-grid")).toBeVisible();
    // The cards are in the SSR payload; the browser must not re-fetch the child list.
    expect(apiCalls, `unexpected client page fetches: ${apiCalls.join(", ")}`).toEqual([]);
  });

  // E2E-9 — the phone composition, REWRITTEN 2026-07-27. It used to assert a two-column
  // tile grid. That was the earlier answer and it still made the reader look at four
  // pictures; below the desktop breakpoint this list is now a STACK OF ROWS — thumbnail
  // pinned left, title and summary beside it, Pointer at the far right (John). The
  // assertion moves with the design rather than pinning the version it replaced.
  //
  // Measured off COMPUTED GEOMETRY, not class names: cards sharing a left edge and stacking
  // vertically is what "a stack of rows" MEANS, so the test still fails if the layout
  // regresses to a grid, whatever the CSS is called.
  test("E2E-9: at phone width the grid is a stack of rows, no horizontal scrollbar", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openPillar(page);

    const m = await page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll<HTMLElement>(".tlr-page-card"));
      const boxes = cards.map((c) => c.getBoundingClientRect());
      const media = document.querySelector<HTMLElement>(".tlr-page-card-media");
      const body = document.querySelector<HTMLElement>(".tlr-page-card-body");
      return {
        count: boxes.length,
        // One per row: every card shares a left edge and each sits below the previous.
        sameLeft: boxes.every((b) => Math.abs(b.left - boxes[0].left) < 1),
        stacked: boxes.every((b, i) => i === 0 || b.top >= boxes[i - 1].bottom - 1),
        // A ROW, not a tile: the thumbnail sits to the LEFT of the text, not above it.
        mediaLeftOfBody:
          !!media && !!body && media.getBoundingClientRect().right <= body.getBoundingClientRect().left + 1,
        // …and it is a thumbnail, not a cover — a small fraction of the row's width.
        mediaWidth: media ? media.getBoundingClientRect().width : 0,
        rowWidth: boxes[0]?.width ?? 0,
        docScroll: document.documentElement.scrollWidth,
        docClient: document.documentElement.clientWidth,
      };
    });

    expect(m.count).toBeGreaterThan(1);
    expect(m.sameLeft, "rows must share a left edge — a grid would not").toBe(true);
    expect(m.stacked, "each row must sit below the previous").toBe(true);
    expect(m.mediaLeftOfBody, "the thumbnail is pinned LEFT of the text").toBe(true);
    expect(m.mediaWidth).toBeLessThan(m.rowWidth / 2);
    // The page body must never scroll horizontally.
    expect(m.docScroll).toBeLessThanOrEqual(m.docClient);
  });

  test("E2E-10: the ItemList JSON-LD matches the rendered grid", async ({ page }) => {
    await openPillar(page);
    const [names, ld] = await Promise.all([
      page
        .locator(".tlr-page-card-title")
        .evaluateAll((els) => els.map((e) => e.textContent?.trim() ?? "")),
      page.evaluate(() => {
        for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
          const doc = JSON.parse(s.textContent!);
          // BACKLOG-0500: the pillar's list is the mainEntity of its CollectionPage.
          const d = doc["@type"] === "CollectionPage" ? doc.mainEntity : doc;
          // The feed blocks emit their own ItemList; ours is the one with ListItems
          // carrying a `url` (theirs wrap an `item` node).
          if (d["@type"] === "ItemList" && d.itemListElement?.[0]?.url) return d;
        }
        return null;
      }),
    ]);
    expect(ld, "no pillar ItemList found").not.toBeNull();
    // HTML and machine data are derived from the same children[] — they cannot drift.
    expect(ld.itemListElement.map((i: { name: string }) => i.name)).toEqual(names);
    expect(ld.numberOfItems).toBe(names.length);
    // The coverless child carries no `image` key at all (not null, not "").
    const withImage = ld.itemListElement.filter((i: { image?: string }) => "image" in i);
    expect(withImage.length).toBe(COVERED);
  });
  // Authoring smoke: the workbench still loads for the album pillar. Cheap, and landing
  // on /workbench (not bounced to /login) is itself the assertion that the persisted
  // admin session is live for this file.
  test("E2E-11: the workbench still loads for the album pillar", async ({ page }) => {
    await page.goto(`/workbench/${PILLAR}/content`);
    await expect(page).toHaveURL(/\/workbench\//);
  });
});
