import {
  expect,
  test,
  request as playwrightRequest,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { expectNoSeriousA11yViolations } from "./axe";
import { solidPng } from "./png";
import { trackConsoleErrors } from "./console";

// The shared admin session auth.setup.ts writes. Inlined rather than imported:
// Playwright forbids a spec importing another TEST file, and auth.setup.ts is one.
const ADMIN_STATE = "e2e/.auth/admin.json";

// ALBUM-04 — PP-14 instance e2e (Jen). Contract:
// docs/testing/2026-07-26-ALBUM-04-test-contract.md §4.
//
// `app/lib/page-cover.test.ts` proves the arithmetic and the state rules exhaustively and
// cheaply. THIS spec exists for what a pure unit suite structurally cannot see:
//
//   1. E2E-1 — that the control is REACHABLE on a code-mode page. The hero UI is gated on
//      blocks mode; migration 0027 seeds three code-mode children, so a copied gate would
//      hide the cover control exactly where ALBUM-07 needs it. No unit test can see a
//      conditional that never renders.
//   2. E2E-3 — whether the preview URL returns a CROPPED image. The backend serves the 4:3
//      crop only for w ∈ {400, 900}; any other width returns a 200 with an UNCROPPED image.
//      Only the decoded pixel ratio catches it, and only a real browser decodes.
//   3. E2E-6 — that a removal actually persists as three nulls. Asserted against the API,
//      not the DOM: an orphaned focal is invisible in a browser and re-frames the next
//      image the author picks.
//   4. E2E-5 — keyboard operability. `e2e/axe.ts` states in its own header that axe does
//      not cover this.
//
// Video ON: the focal interaction is the evidence.
test.use({ video: "on" });

// ── The fixture is OWNED BY THIS FILE, created in beforeAll and deleted in afterAll ──
//
// It deliberately does NOT reuse `album-fixture`. That pillar is asserted by HARD COUNTS
// in album-card-grid.spec.ts (`toHaveCount(COVERED + BARE)`, `ld.numberOfItems`), so giving
// `af-bare` a cover — or adding a fifth child — fails a DIFFERENT spec file, which is the
// worst diagnostic available and a straight PQ-7 violation (no test depends on another's
// state). This spec MUTATES covers, so it owns disposable data.
//
// Nor does it live in fixtures.setup.ts: a persistent extra pillar would change the pillar
// badge count that editor-pages-table.spec.ts asserts (currently quarantined — a sleeping
// trap is still a trap). Created and destroyed inside this file's lifetime, with
// `workers: 1` and serial files, no other spec ever observes it.
const PILLAR = "cover-ui-fixture";
const CODE_CHILD = "cu-code"; // content_mode: "code" — the AC-A4.01 case
const TARGET_CHILD = "cu-target"; // the mutation target
const IMAGE_NAME = "cover-ui-fixture.png";

let api: APIRequestContext;
let mediaId = "";


/** The cover section's focal frame — the one control this spec drives.
 *
 * Scoped to `.tlr-cover-block`, because the frame class is no longer the cover's own: the
 * cover, the hero image and the Text Hero background became ONE `ImageControl` primitive
 * (John, 2026-07-29), and `.tlr-image-control-frame` now matches whichever of them is on
 * screen. On a Text Hero page that is three frames, not one. */
const FRAME = ".tlr-cover-block .tlr-image-control-frame";
// The editor addresses a page by its BARE slug even when it is a child — the loader
// resolves the parent itself (workbench.$slug.tsx loader). The composite path is the
// public/API shape, not the editor's.
const editorUrl = (slug: string) => `/workbench/${slug}`;

/**
 * Complete a cover pick through the SHARED ImagePicker (AC-A4.02) — the same idiom
 * image-block.spec.ts uses, which is the point of there being one picker.
 * `metadata: "none"` collects no alt, so the flow is: select the option, confirm.
 */
async function pickCover(page: Page) {
  const picker = page.getByRole("listbox", { name: /choose an image from the library/i });
  await expect(picker).toBeVisible();
  await picker.getByRole("option", { name: new RegExp(IMAGE_NAME, "i") }).first().click();
  await page.getByRole("button", { name: /^use image$/i }).click();
}

async function readPage(slug: string) {
  const res = await api.get(`/api/pages/${PILLAR}/${slug}?preview=1`);
  expect(res.ok(), `could not read ${slug} (${res.status()})`).toBeTruthy();
  return res.json();
}

/** Put a child back to a known cover state — every test starts from one (PQ-7). */
async function resetCover(slug: string, mode: "code" | "blocks" = "blocks") {
  const res = await api.put(`/api/pages/${PILLAR}/${slug}`, {
    data: {
      title: slug === CODE_CHILD ? "Code Child" : "Cover Target",
      html: mode === "code" ? "<section><p>code-mode child</p></section>" : "",
      js: "",
      scss: "",
      status: "published",
      content_mode: mode,
      thumbnail_media_id: null,
      thumbnail_focal_x: null,
      thumbnail_focal_y: null,
    },
  });
  expect(res.ok(), `could not reset ${slug} (${res.status()}): ${await res.text()}`).toBeTruthy();
}

/**
 * Save-on-navigate: there is no Save button — switching tabs is what PUTs (that is the
 * design), so every persistence assertion has to leave the Page tab first. Waiting on the
 * response rather than a timeout is the section-float.spec.ts idiom: the route action
 * posts to the editor URL, so the PUT is identifiable.
 */
async function saveAndLeave(page: Page, slug: string) {
  const putDone = page.waitForResponse(
    (r) => r.request().method() === "PUT" && r.url().includes(`/workbench/${slug}`),
  );
  await page.getByRole("link", { name: "Content", exact: true }).click();
  await putDone;
}

test.beforeAll(async () => {
  // A cold instance is the only kind CI builds, so the provisioning gets a generous
  // budget — and an explicit one: a beforeAll hook is capped at the CONFIG timeout
  // regardless of what its own awaits request, and a hook timeout is not catchable
  // (it aborts the file with "N did not run"). ALBUM-03 lost a run to exactly this.
  test.setTimeout(120_000);

  api = await playwrightRequest.newContext({
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:8080",
    storageState: ADMIN_STATE,
  });

  // 1000×1250 — large enough that BOTH allowlisted crop widths (400 and 900) are real
  // crops. The media route downscales only and caps at the source width, so a small
  // source silently yields a wrong-aspect 200 that E2E-3 would happily pass.
  const upload = await api.post("/api/media", {
    multipart: {
      file: { name: IMAGE_NAME, mimeType: "image/png", buffer: solidPng(1000, 1250, [31, 58, 95]) },
      name: IMAGE_NAME,
    },
  });
  if (upload.status() === 201) {
    mediaId = (await upload.json()).id;
  } else {
    // Dedup keys on the exact filename, so a re-run 409s — resolve the existing row
    // rather than failing. This setup must be idempotent.
    const list = await api.get("/api/media?limit=200");
    const body = await list.json();
    const items: Array<{ id: string; filename: string }> = Array.isArray(body)
      ? body
      : (body.items ?? []);
    // Match on the STEM, not equality. The backend stores the upload as
    // `<name>-<uuid>.<ext>`, so `filename === IMAGE_NAME` never matches an existing row —
    // the lookup silently falls through, a fresh copy is uploaded on every run, and the
    // library grows. That inflation is not cosmetic: every extra image is another thumbnail
    // the picker fetches, and this file already runs close to the per-IP request budget
    // (see PACE_MS), so a few warm re-runs are enough to start 429ing. Same latent trap in
    // fixtures.setup.ts, which is why album-fixture-*.png accumulates there too — flagged
    // to Jen, not fixed here.
    const stem = IMAGE_NAME.replace(/\.[^.]+$/, "");
    const found = items.find((m) => m.filename.startsWith(stem));
    expect(found, `upload returned ${upload.status()} and ${IMAGE_NAME} is not in the library`)
      .toBeTruthy();
    mediaId = found!.id;
  }

  const ensure = async (slug: string, parent?: string) => {
    const path = parent ? `${parent}/${slug}` : slug;
    if ((await api.get(`/api/pages/${path}?preview=1`)).status() !== 404) return;
    const data: Record<string, unknown> = { slug, title: slug, html: "", js: "", scss: "" };
    if (parent) data.parent_slug = parent;
    // header, not private — a child may only hang off a pillar (see the block below).
    else data.nav_area = "header";
    const created = await api.post("/api/pages", { data });
    expect(
      created.ok(),
      `could not create '${path}' (${created.status()}): ${await created.text()}`,
    ).toBeTruthy();
  };

  // THE PILLAR IS MADE **AND PUT INTO `header`** BEFORE EITHER CHILD EXISTS.
  //
  // Ordering, not decoration. A child may only hang off a pillar — top-level AND header
  // (2026-09-11) — so the parent has to already be one when the child is created. This
  // block used to create pillar-then-children and PUT the pillar's nav_area last, which
  // was fine while any top-level page could parent and became a guaranteed 422 the moment
  // that stopped being true.
  //
  // `private` was the old value and its reason was real: it kept a throwaway pillar out of
  // the 5-pillar header cap. The cap is not at risk here — this is the third header pillar
  // of five on a cold instance (home is excluded; `our-story` and `album-fixture` are the
  // other two) — and the teardown below deletes it, so nothing outside this file's lifetime
  // ever sees it. On a WARM instance a run that died mid-way can leave the pillar behind;
  // `ensure` skips a page that already exists, so the PUT below is what guarantees it is a
  // header pillar rather than whatever the last run left (PQ-7).
  await ensure(PILLAR);
  const pillar = await api.put(`/api/pages/${PILLAR}`, {
    data: {
      title: "Cover UI Fixture",
      html: "",
      js: "",
      scss: "",
      status: "published", // a draft parent 404s every child URL and empties the grid
      content_mode: "blocks",
      nav_area: "header",
    },
  });
  expect(pillar.ok(), `could not put the pillar (${pillar.status()})`).toBeTruthy();

  await ensure(CODE_CHILD, PILLAR);
  await ensure(TARGET_CHILD, PILLAR);

  await resetCover(CODE_CHILD, "code");
  await resetCover(TARGET_CHILD);
});

// Spread the file's request volume across the limiter's 60s window (see PACE_MS above).
// A hook, not a sprinkling of sleeps inside tests: the pacing is a property of the FILE's
// relationship with the rate limiter, not of any one assertion.
test.beforeEach(async () => {
  await pace();
});

test.afterAll(async () => {
  // Teardown is what keeps this fixture invisible to every other spec. Children first —
  // the parent cannot be removed while they reference it.
  for (const slug of [CODE_CHILD, TARGET_CHILD]) {
    await api.delete(`/api/pages/${PILLAR}/${slug}`);
  }
  await api.delete(`/api/pages/${PILLAR}`);
  await api.dispose();
});

// NO blanket beforeEach reset — deliberately. The backend applies a general per-IP budget
// of 120 requests / 60s (SEC-03, `core/rate_limit.py`), and it counts EXTERNAL traffic:
// the browser's own /api calls and every media image fetched through Caddy, plus this
// file's direct API calls. SSR is exempt (no X-Forwarded-For), so page renders are free —
// but a per-test reset is not. The first cold run of this spec exhausted the window at
// test 9 and 429'd, which then took the whole file down with it.
//
// So each test states its OWN precondition in ONE PUT instead. That is also the better
// test design: the precondition is visible in the test that depends on it (PQ-7 — one
// known state, declared where it is needed) rather than in a hook three screens away.
// PACING — this file is throttled on purpose, and the number is not arbitrary.
//
// The backend applies a general per-IP budget of 120 requests / 60s (SEC-03,
// `core/rate_limit.py`) to every EXTERNAL request — one carrying X-Forwarded-For, which
// Caddy adds. SSR loader fetches are genuinely exempt (`backendHeaders` forwards only the
// cookie), so page renders are free; what costs is the browser's own media fetches and
// this file's direct API calls, and they all share ONE bucket because they share one IP.
//
// Measured on a cold instance: unpaced, this file spends the whole budget in ~16s and the
// remaining tests 429. That is not a product defect — it is a security control doing its
// job against a client that behaves like nothing a human does. So the harness paces itself
// to fit, rather than the control being weakened for the harness's convenience.
//
// Left as a finding for Cesar/Orly, NOT worked around silently: as the quarantined editor
// specs come back, the SUITE's aggregate will meet the same ceiling, and pacing every file
// is not a strategy. The durable fix is to make the budget configurable
// (`GENERAL_MAX_REQUESTS` is already "tunable; one number, one place") so a CI instance can
// raise it while production keeps 120. That is a change to a security control and belongs
// to Orly and Pete, not to a frontend story.
const PACE_MS = 9_000;
const pace = () => new Promise((r) => setTimeout(r, PACE_MS));

const setCover = (data: Record<string, unknown>) =>
  api.put(`/api/pages/${PILLAR}/${TARGET_CHILD}`, {
    data: {
      title: "Cover Target",
      html: "",
      js: "",
      scss: "",
      status: "published",
      content_mode: "blocks",
      thumbnail_media_id: null,
      thumbnail_focal_x: null,
      thumbnail_focal_y: null,
      ...data,
    },
  });

test("E2E-1: the cover control is present on a CODE-mode page", async ({ page }) => {
  // The AC-A4.01 case, and the one this whole story turns on: 0027's seeded children are
  // code-mode, so a cover control gated like the hero would be invisible on exactly the
  // pages ALBUM-07 sets covers on. Nothing below this line can catch that.
  await page.goto(editorUrl(CODE_CHILD));
  // Renamed "Cover" → "Cover image" (John, 2026-07-29): the label names the THING, and
  // the section holds an image, not an abstraction.
  await expect(page.getByText("Cover image", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /add cover image/i })).toBeVisible();
  // And the hero control is correctly absent — proving the two gate differently rather
  // than that this page happens to show everything.
  await expect(page.getByRole("button", { name: /add hero image/i })).toHaveCount(0);
});

test("E2E-2/3/9/12: a picked cover persists, previews as a REAL 4:3 crop, and reaches the card grid", async ({
  page,
}) => {
  await setCover({}); // start coverless: this test drives the ADD path
  await page.goto(editorUrl(TARGET_CHILD));
  await page.getByRole("button", { name: /add cover image/i }).click();
  // The shared ImagePicker (AC-A4.02) — choose from the library, not a bespoke surface.
  await pickCover(page);
  await expect(page.locator(FRAME)).toBeVisible();

  await saveAndLeave(page, TARGET_CHILD);

  // E2E-2 — the re-read, not the optimistic client state.
  await page.goto(editorUrl(TARGET_CHILD));
  const frame = page.locator(FRAME);
  await expect(frame).toBeVisible();
  const persisted = await readPage(TARGET_CHILD);
  expect(persisted.thumbnail_media_id).toBe(mediaId);

  // E2E-3 — the crop assertion. The frame paints a background-image, so read the URL out
  // of the computed style and decode it: `src` containing `ar=4x3` proves the REQUEST and
  // says nothing about the RESPONSE (reference_ar4x5_width_allowlist).
  const url = await frame.evaluate((el) => {
    const m = /url\("?([^")]+)"?\)/.exec(getComputedStyle(el).backgroundImage);
    return m ? m[1] : null;
  });
  expect(url, "the cover frame paints no background image").toBeTruthy();
  expect(url).toContain("w=400");
  expect(url).toContain("ar=4x3");

  const res = await api.get(url!);
  expect(res.status(), `the cover rendition did not serve: ${url}`).toBe(200);
  const decoded = await page.evaluate(
    (src) =>
      new Promise<{ w: number; h: number }>((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
        img.onerror = () => reject(new Error(`could not decode ${src}`));
        img.src = src;
      }),
    url!,
  );
  expect(decoded.w / decoded.h).toBeCloseTo(4 / 3, 2); // 4:3, decoded — not claimed

  // E2E-9 — the Pages list shows the cover (ADR-0105). This AC was once dropped on a false
  // premise: no cover column existed on the page list then, only the schema field. Content →
  // Pages now leads each row with the page's effective cover (`GET /api/pages?covers=true`, the
  // card chain), so the authored cover must be the picture in its row. A child sits under its
  // collapsed pillar, so find it the way an author would: search flattens the list.
  await page.goto("/workbench/content");
  await page.getByPlaceholder("Search…").fill("Cover Target");
  const listRow = page.getByRole("row", { name: /cover target/i });
  await expect(listRow.locator(`img[src^="/api/media/${mediaId}?w="]`)).toHaveCount(1);

  // E2E-12 — the round trip. The cover authored above must reach ALBUM-03's public card
  // grid: that is the story's actual claim, and the only assertion that proves the picker
  // is wired to the thing that renders.
  await page.goto(`/${PILLAR}`);
  const card = page.locator(".tlr-page-card", { hasText: /cover target/i });
  await expect(card).toBeVisible();
  const cover = card.locator(".tlr-page-card-img");
  await expect(cover).toHaveCount(1);
  await expect(cover).toHaveAttribute("src", /w=400/);
  await expect(cover).toHaveAttribute("src", /ar=4x3/);

  // And clearing it returns the card to the typographic cover — the fallback is live,
  // not merely unit-true.
  await setCover({});
  await page.goto(`/${PILLAR}`);
  const bare = page.locator(".tlr-page-card", { hasText: /cover target/i });
  await expect(bare.locator(".tlr-page-card-img")).toHaveCount(0);
  await expect(bare.locator(".tlr-page-card-cover-type")).toHaveCount(1);
});

test("E2E-4: clicking the frame sets a focal point that survives a reload", async ({ page }) => {
  await setCover({ thumbnail_media_id: mediaId });
  await page.goto(editorUrl(TARGET_CHILD));
  const frame = page.locator(FRAME);
  await expect(frame).toBeVisible();

  const box = (await frame.boundingBox())!;
  // Upper-left quadrant — a point no default could produce (centre is 0.5/0.5).
  await page.mouse.click(box.x + box.width * 0.25, box.y + box.height * 0.2);
  await saveAndLeave(page, TARGET_CHILD);

  const saved = await readPage(TARGET_CHILD);
  expect(saved.thumbnail_focal_x).toBeGreaterThan(0.15);
  expect(saved.thumbnail_focal_x).toBeLessThan(0.35);
  expect(saved.thumbnail_focal_y).toBeGreaterThan(0.1);
  expect(saved.thumbnail_focal_y).toBeLessThan(0.3);

  // And the dot renders where the value says it is, on a fresh load.
  await page.goto(editorUrl(TARGET_CHILD));
  const left = await page
    .locator(".tlr-hero-focal-dot")
    .first()
    .evaluate((el) => (el as HTMLElement).style.left);
  expect(parseFloat(left)).toBeCloseTo(saved.thumbnail_focal_x * 100, 0);
});

test("E2E-5: the focal point is settable by KEYBOARD alone", async ({ page }) => {
  await setCover({ thumbnail_media_id: mediaId });
  await page.goto(editorUrl(TARGET_CHILD));
  const frame = page.locator(FRAME);
  await expect(frame).toBeVisible();

  // Focus it as a keyboard user would reach it, then nudge — never a click. `Enter` on a
  // click-position handler has no coordinates to give, which is why the nudge exists.
  await frame.focus();
  await expect(frame).toBeFocused();
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowRight");
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowUp");
  await saveAndLeave(page, TARGET_CHILD);

  const saved = await readPage(TARGET_CHILD);
  expect(saved.thumbnail_focal_x).toBeCloseTo(0.55, 3); // centre + 5 × 1%
  expect(saved.thumbnail_focal_y).toBeCloseTo(0.47, 3); // centre − 3 × 1%
});

test("E2E-6/E2E-7: removing a cover clears ALL THREE fields, and the next pick starts fresh", async ({
  page,
}) => {
  await setCover({ thumbnail_media_id: mediaId, thumbnail_focal_x: 0.2, thumbnail_focal_y: 0.8 });
  await page.goto(editorUrl(TARGET_CHILD));
  await expect(page.locator(FRAME)).toBeVisible();

  await page.getByRole("button", { name: /remove cover/i }).click();
  await expect(page.locator(FRAME)).toHaveCount(0);
  await saveAndLeave(page, TARGET_CHILD);

  // E2E-6 — asserted on the API PAYLOAD. An orphaned focal is invisible in the browser,
  // so a DOM assertion here would pass while the row stayed wrong.
  const cleared = await readPage(TARGET_CHILD);
  expect(cleared.thumbnail_media_id).toBeNull();
  expect(cleared.thumbnail_focal_x).toBeNull();
  expect(cleared.thumbnail_focal_y).toBeNull();

  // E2E-7 — a re-pick starts at auto-centre, not the removed image's framing.
  await page.goto(editorUrl(TARGET_CHILD));
  await page.getByRole("button", { name: /add cover image/i }).click();
  await pickCover(page);
  await expect(page.locator(FRAME)).toBeVisible();
  await saveAndLeave(page, TARGET_CHILD);

  const repicked = await readPage(TARGET_CHILD);
  expect(repicked.thumbnail_media_id).toBe(mediaId);
  expect(repicked.thumbnail_focal_x).toBeNull();
  expect(repicked.thumbnail_focal_y).toBeNull();
});

test("E2E-10/E2E-11: the cover section is accessible and the console stays clean", async ({
  page,
}) => {
  const errors = trackConsoleErrors(page);
  await setCover({ thumbnail_media_id: mediaId });
  await page.goto(editorUrl(TARGET_CHILD));
  await expect(page.locator(FRAME)).toBeVisible();

  await expectNoSeriousA11yViolations(page);
  expect(errors, `console errors: ${errors.join(" | ")}`).toHaveLength(0);
});
