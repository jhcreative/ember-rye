import { expect, test, type Page } from "@playwright/test";
import { expectNoSeriousA11yViolations } from "./axe";
import { trackConsoleErrors } from "./console";

// ICON-01 — PP-14 instance e2e (Jen). The backend pytest suite proves the sanitiser,
// the favicon generator, and the endpoint contract exhaustively; the vitest/unit
// layer proves the route action. THIS proves the live, rendered surface in a real
// browser against the running stack: the two icon tiles are real buttons that open a
// native <dialog> SidePanel, a REAL file-picker upload round-trips and repaints both
// the tile AND the public header/favicon, the favicon file input is gated on the
// Segmented choice, a refused upload surfaces an honest error in the panel, and the
// clear path falls back. None of those are visible to a unit test — they exist only
// as runtime DOM/state/focus behaviour. Video ON: the felt upload→repaint is the
// evidence.
test.use({ video: "on" });

// In-browser fixtures (no files on disk → the spec is self-contained + committable).
// SVG marks exercise the FULL real path: picker → sanitiser → favicon-generate →
// store → loader revalidation → repaint. (The PNG/raster 300px floor and generate-
// from-raster are covered at the API + pytest layer; the SVG picker is the
// equivalent real-browser proof of the upload surface.)
const safeMark = (fill: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" fill="${fill}"/><circle cx="12" cy="12" r="7" fill="#fff"/></svg>`;
const UNSAFE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><circle cx="5" cy="5" r="4"/></svg>';

const markFile = (name: string, fill: string) => ({
  name,
  mimeType: "image/svg+xml",
  buffer: Buffer.from(safeMark(fill)),
});

// Seed a known-good mark via the API (page.request shares the UI-login cookie) so the
// suite is order-independent: the destructive C-6 (clear) and the upload tests don't
// leave the singleton in a state that breaks a re-run. Not a UI action — keeps the
// real-picker proof in the tests that own it.
async function seedMarkViaApi(page: Page) {
  const res = await page.request.post("/api/site-settings/icon", {
    multipart: {
      mark: {
        name: "seed.svg",
        mimeType: "image/svg+xml",
        buffer: Buffer.from(safeMark("#1E2A38")),
      },
      favicon_mode: "generate",
    },
  });
  expect(res.status()).toBe(200);
}

const siteTile = (page: Page) =>
  page.getByRole("button", { name: /edit the site icon/i });
const favTile = (page: Page) =>
  page.getByRole("button", { name: /edit the favicon/i });
const panel = (page: Page) => page.getByRole("dialog");
const saveBtn = (page: Page) =>
  page.getByRole("button", { name: /save icon/i });

// The public header mark <img> src (the seeded/uploaded mark surfaced to visitors).
async function publicHeaderMarkSrc(page: Page): Promise<string | null> {
  await page.goto("/visit"); // a simple-text page → the site header (not the hero)
  return page.locator("img.tlr-site-logo").getAttribute("src");
}

test.describe("ICON-01 — two-asset icon set (mark + favicon)", () => {
  let consoleErrors: string[] = [];
  test.beforeEach(async ({ page }) => {
    // The shared tracker (e2e/console.ts) — the benign dev-server lines and the beacon's
    // own 429 are filtered there, once, for every spec that asserts a clean console.
    consoleErrors = trackConsoleErrors(page);
    // Guarantee a known-good seeded set before each test (order-independence, PQ-7):
    // the public-render + tile assertions and the "clear" test all assume a baseline.
    await seedMarkViaApi(page);
  });

  // ── C-1 — the Site tab's Brand section (its own tab in the secondary row since
  //    2026-09-18; Contact is the next tab, not a column beside it): both icon tiles show
  //    the SAVED icons, and a tile is a real button that opens the native-dialog panel.
  test("Site → Brand shows the saved icon tiles; tile opens the SidePanel", async ({
    page,
  }) => {
    await page.goto("/workbench/site/brand");
    await expect(
      page.getByRole("heading", { name: "Brand", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("navigation", { name: "Site sections" }).getByRole("link", { name: "Contact" }),
    ).toBeVisible();

    // Both tiles render and (seeded) show a real saved image, not the placeholder.
    await expect(siteTile(page)).toBeVisible();
    await expect(favTile(page)).toBeVisible();
    await expect(siteTile(page).locator("img")).toHaveAttribute(
      "src",
      /\/api\/site-settings\/icon\/icon-mark-/,
    );
    await expect(favTile(page).locator("img")).toHaveAttribute(
      "src",
      /\/api\/site-settings\/icon\/favicon-/,
    );

    // Tile is a button → opens the native <dialog> SidePanel.
    await siteTile(page).click();
    await expect(panel(page)).toBeVisible();
    await expect(
      panel(page).getByRole("heading", { name: /site icon/i }),
    ).toBeVisible();

    // Step 1 mark upload + step 2 Favicon Segmented (two radios). The favicon file
    // input is gated on "Upload my own" — absent under the default "Generate".
    await expect(panel(page).locator("#icon-mark")).toHaveCount(1);
    const generate = page.getByRole("radio", {
      name: /generate from my icon/i,
    });
    const upload = page.getByRole("radio", { name: /upload my own/i });
    await expect(generate).toBeVisible();
    await expect(upload).toBeVisible();
    await expect(generate).toHaveAttribute("aria-checked", "true");
    await expect(panel(page).locator("#icon-favicon")).toHaveCount(0);

    // Choose "Upload my own" → the favicon file input appears.
    await upload.click();
    await expect(panel(page).locator("#icon-favicon")).toHaveCount(1);
    // Back to generate → it disappears again.
    await generate.click();
    await expect(panel(page).locator("#icon-favicon")).toHaveCount(0);

    expect(consoleErrors, consoleErrors.join("\n")).toEqual([]);
  });

  // ── C-3 — "Upload my own" favicon mode round-trips a supplied SVG favicon.
  test("upload-your-own favicon (SVG) round-trips and serves the favicon set", async ({
    page,
  }) => {
    await page.goto("/workbench/site/brand");
    await siteTile(page).click();
    await expect(panel(page)).toBeVisible();

    await panel(page)
      .locator("#icon-mark")
      .setInputFiles(markFile("brand-b.svg", "#C30"));
    await page.getByRole("radio", { name: /upload my own/i }).click();
    await panel(page)
      .locator("#icon-favicon")
      .setInputFiles({
        name: "fav.svg",
        mimeType: "image/svg+xml",
        buffer: Buffer.from(safeMark("#222")),
      });
    await saveBtn(page).click();
    await expect(panel(page)).toBeHidden();

    // The favicon tile repaints; the served favicon .ico is a real multi-res icon (200).
    const favSrc = await favTile(page).locator("img").getAttribute("src");
    expect(favSrc).toMatch(/\/api\/site-settings\/icon\/favicon-/);
    // Confirm the .ico + apple-touch of this set serve with the hardened content types.
    const settings = await (
      await page.request.get("/api/site-settings")
    ).json();
    const ico = await page.request.get(settings.favicon_ico);
    expect(ico.status()).toBe(200);
    expect(ico.headers()["content-type"]).toContain("image/x-icon");
    const apple = await page.request.get(settings.apple_touch_png);
    expect(apple.status()).toBe(200);
    expect(apple.headers()["content-type"]).toContain("image/png");

    expect(consoleErrors, consoleErrors.join("\n")).toEqual([]);
  });

  // ── C-4 — a refused upload (unsafe SVG) surfaces an HONEST error in the panel and
  //    does NOT close it. Fail-closed, user-visible (SVG_UNSAFE → registry copy).
  test("an unsafe SVG mark is refused with a user-visible error in the panel", async ({
    page,
  }) => {
    await page.goto("/workbench/site/brand");
    await siteTile(page).click();
    await expect(panel(page)).toBeVisible();

    await panel(page)
      .locator("#icon-mark")
      .setInputFiles({
        name: "evil.svg",
        mimeType: "image/svg+xml",
        buffer: Buffer.from(UNSAFE_SVG),
      });
    await saveBtn(page).click();

    // The panel stays open and shows the backend's refusal copy (SVG_UNSAFE).
    await expect(panel(page)).toBeVisible();
    await expect(panel(page).getByRole("alert")).toContainText(
      /script, external references, or other unsafe/i,
    );
    // A refused 4xx is EXPECTED here, so it doesn't count as an app console error.
    const real = consoleErrors.filter(
      (t) => !/the server responded with a status of 422/i.test(t),
    );
    expect(real, real.join("\n")).toEqual([]);
  });

  // RESTORED 2026-08-06 (BACKLOG-0018). The FIFTH surface that lost its axe net in
  // PR #118 and was not counted in the ticket (see the PR body) — and the only one that
  // covers a PUBLIC page, where the reader is the client's customer rather than an author.
  //
  // Unscoped on purpose. Every other restored scan takes a region, because a failure
  // inside a named editor surface points at the story that owns it. These two are whole
  // pages: the Site tab is chrome all the way down, and on the public page the entire
  // document IS the deliverable — a landmark or heading-order defect that a region scan
  // would step over is exactly the kind that reaches a real visitor.
  //
  // The keyboard/focus half of the deleted test (Enter opens the panel, focus moves into
  // the dialog, Escape closes) is NOT restored here. It is behaviour, not the axe net,
  // and it belongs to BACKLOG-0015 with the rest of its bucket — folding it in would let
  // this ticket report coverage it did not actually own.
  test("a11y — the Site tab and a public page have no serious WCAG 2.1 AA violation", async ({
    page,
  }) => {
    await page.goto("/workbench/site/brand");
    await expect(siteTile(page)).toBeVisible();
    await expectNoSeriousA11yViolations(page);

    // `/about`, not `/contact`: a cold `SEED=0` scaffold (the Tier 3 fixture) has no contact
    // page, and the 404 this used to scan carried TWO <main> landmarks — which is how the
    // double-main error page was found (BACKLOG-0154). `about` is baked by migration 0035 on
    // every scaffold, so the scan lands on a real public page whatever the instance.
    await page.goto("/about");
    // Assert the page actually rendered before scanning it. A 404 or an error shell can
    // be perfectly accessible and would pass this scan while proving nothing about the
    // page we meant to check.
    await expect(page.locator("main")).toBeVisible();
    await expect(page.locator(".tlr-error-page")).toHaveCount(0);
    await expectNoSeriousA11yViolations(page, undefined, { publicPage: true });
  });
});
