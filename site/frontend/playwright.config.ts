import { defineConfig, devices } from "@playwright/test";

import { SESSION_SPEC_PATTERN } from "./e2e/session-specs";

// PR #240 (John: "tests should accommodate empty state" and "we don't want seed data to ship to
// prod ever"). The Traffic Ledger specs that need RECORDED traffic — a page-shaped 404, a closed
// month, a crawler's fetch — live in `*.ledger-data.spec.ts` and run only in the opt-in
// `chromium-ledger-data` project below, which EXISTS only when E2E_ACCESS_LOG names the instance's
// seeded access log (the BACKLOG-0265 recipe, docs/runbooks/local-gate.md "the 0265-surface Tier
// 2"). The default run never sees them: not skipped inside it, absent from it, so a green default
// run never reports data scenarios it did not assert (PP-10). Every default spec holds on the cold
// instance's EMPTY ledger.
// v0.9.99 (BACKLOG-0279/0283): the shop's data scenarios (orders, which a cold instance can't
// record) ride the same opt-in project as `*.shop-data.spec.ts`. tools/clienttest/seed-gate.sh
// seeds both the traffic log and the orders on the disposable instance.
const LEDGER_DATA_SPECS = /\.(ledger|shop)-data\.spec\.ts$/;
// E2E_VIEWPORT=WxH runs the `chromium` project at another window — a targeted run at a story's AC
// sizes (BACKLOG-0393: 1440x900, 1280x720, 390x844). Unset, the project keeps Desktop Chrome's.
//
// LOUD, NEVER SILENT (0393 cold review L-11). Exported in a shell, it used to make the next full
// Tier 3 run every chromium spec at that size without a word. So it is honoured only on a TARGETED
// run, one that passes `--no-deps` (as the story's command line does; a full run needs its setup
// projects), and the run says which window it uses. Anywhere else, and malformed, it refuses.
// Workers load this file again with their own argv, so only the runner (no TEST_WORKER_INDEX) checks.
const RAW_VIEWPORT = process.env.E2E_VIEWPORT ?? "";
const VIEWPORT = /^(\d+)x(\d+)$/.exec(RAW_VIEWPORT);
if (RAW_VIEWPORT && process.env.TEST_WORKER_INDEX === undefined) {
  if (!VIEWPORT || !process.argv.includes("--no-deps")) {
    throw new Error(
      `E2E_VIEWPORT=${RAW_VIEWPORT} is for a targeted run: WxH, with --no-deps. ` +
        "A full run (Tier 3) never takes it — unset it: `unset E2E_VIEWPORT`.",
    );
  }
  console.log(`[e2e] E2E_VIEWPORT: the chromium project runs at ${VIEWPORT[1]}×${VIEWPORT[2]}, not Desktop Chrome's.`);
}
const viewportOverride = VIEWPORT ? { viewport: { width: Number(VIEWPORT[1]), height: Number(VIEWPORT[2]) } } : {};
// The touch-sensitive surfaces both phone projects run (see `webkit-mobile` below).
const PHONE_SPECS = /(hero-.*|video-gallery-phone)\.spec\.ts/;
const ledgerDataProject = process.env.E2E_ACCESS_LOG
  ? [
      {
        name: "chromium-ledger-data",
        testMatch: LEDGER_DATA_SPECS,
        use: {
          ...devices["Desktop Chrome"],
          storageState: "e2e/.auth/admin.json",
          video: "on" as const,
        },
        // Off the default chain on purpose: a data failure here must not take the default
        // projects down with it, and it needs only a session and the fixtures' published pages.
        dependencies: ["fixtures"],
      },
    ]
  : [];

// BACKLOG-0296 — THE ROLE SUITES. Each role sees its own Workbench (an author: Content only; an
// editor: every section, no admin account), so the Workbench is tested AS each role: `as-admin`,
// `as-editor`, `as-author`, each signed in once (admin by auth.setup.ts, the other two by
// roles.setup.ts) and each recording video. They run `*.roles.spec.ts` by default.
//
// Opt-in like the data project: the editor and author fixture accounts exist only on a SEEDED
// instance (tools/clienttest/seed-gate.sh), because a cold one can't activate an account (it takes
// an emailed reset). Set E2E_ROLES=1 to define them; the default Tier 3 never contains them.
//
// DEMO ANY WORKBENCH FEATURE AS A ROLE: E2E_ROLE_SPECS widens what a role project runs, so any
// spec can be recorded as any role — `tools/clienttest/demo-as.sh <role> <spec>` does it and
// prints where the video landed.
const ROLE_SPECS = process.env.E2E_ROLE_SPECS
  ? new RegExp(process.env.E2E_ROLE_SPECS)
  : /\.roles\.spec\.ts$/;
const roleProjects = process.env.E2E_ROLES
  ? [
      { name: "roles-setup", testMatch: /roles\.setup\.ts/ },
      ...(["admin", "editor", "author"] as const).map((role) => ({
        name: `as-${role}`,
        testMatch: ROLE_SPECS,
        use: {
          ...devices["Desktop Chrome"],
          storageState: `e2e/.auth/${role}.json`,
          // Full viewport size: Playwright's default scales a 1280×720 page down to 800×450,
          // too small to read a tab label in a demo.
          video: { mode: "on" as const, size: { width: 1280, height: 720 } },
          // A demo has to be watchable: E2E_DEMO_SLOWMO (ms per action; demo-as.sh sets it) slows
          // the browser so the video shows each step. Unset in a gate run, which stays fast.
          launchOptions: { slowMo: Number(process.env.E2E_DEMO_SLOWMO ?? 0) },
        },
        dependencies: [role === "admin" ? "setup" : "roles-setup"],
      })),
    ]
  : [];

// Playwright e2e for the generated instance (BP-5: Playwright is the testing
// standard; "high-quality screencast video"). Drives a REAL browser against the
// running stack — the layer above regress.sh's curl smoke. Point E2E_BASE_URL at
// the truth loop (:8080) or any deployed instance.
//
// Note: cookies are `Secure`; chromium treats http://localhost as a secure
// context, so the session + companion cookies work over the local :8080 origin.
export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  expect: { timeout: 10_000 },
  fullyParallel: false, // no parallelism WITHIN a file
  // The whole suite shares ONE admin session (see e2e/auth.setup.ts); `fullyParallel:
  // false` alone does not serialize across files, so a timing-sensitive spec
  // (sliding-session's token-expiry window) gets contended by another file's session
  // activity → a flake. One worker = true serial = honest shared-session model (PQ-7).
  //
  // Kept at 1 deliberately. The suite's runtime problem was never parallelism — it was
  // ~98 logins against a 5-per-60s limiter (each rate-limited test burning ~45s in a
  // 3×15s retry). storageState removes the logins entirely, which is the actual fix;
  // raising workers would only have spread the same 429s across more browsers while
  // breaking the shared-session model this spec set is built on.
  workers: 1,

  // ONE RETRY ON CI, AND IT IS ABOUT BLAST RADIUS, NOT ABOUT GOING GREEN (BACKLOG-0027).
  //
  // The projects below form a chain: `chromium-admin-lists → chromium → chromium-narrow →
  // chromium-short → webkit-mobile → chromium-mobile → chromium-session`. That ordering is deliberate and stays (BACKLOG-0020 —
  // the session-destroying specs must run last). Its cost is that Playwright skips every
  // dependent project when a dependency has ANY failure, so a single flaky assertion at the
  // head of the chain takes the whole suite with it. Measured, 2026-08-07: one racing
  // assertion in `workbench-admin-lists` — test 8 of 126 — produced
  // `1 failed · 7 passed · 117 did not run`. Ninety-three per cent of the suite went dark, and
  // the PR page showed one red tick that looked the same as any other.
  //
  // A retry converts that intermittent failure into Playwright's own **flaky** outcome, the
  // chain continues, and the other 117 tests are actually measured. A test that is genuinely
  // broken still fails both attempts and still fails the build — retries do not hide those.
  //
  // WHAT THIS IS NOT: permission to stop caring. `flaky` is a THIRD outcome, printed separately
  // from passed and failed, and it means "this suite lied to you once." Every flaky line is a
  // data point for BACKLOG-0027 and belongs in it — the point of retrying is to MEASURE the
  // rate rather than to hide it, and a run that reports flakes is not a clean run. If the
  // count is not going down, this setting has become the problem it was added to expose.
  //
  // Local runs keep 0: on a laptop the immediate red is the fastest feedback, and nobody is
  // blocked behind it.
  retries: process.env.CI ? 1 : 0,
  // THE DISPLAY IS PART OF THE FIXTURE on a Mac. With it asleep, Playwright's WebKit leaks
  // blocked `NSAnimation` threads until GCD's pool is full, and the webkit-mobile lane's next
  // `newContext()` hangs 30 s — v0.9.98's overnight AC-03 failure. Mechanism and evidence in
  // the file; a no-op off macOS.
  globalSetup: "./e2e/keep-display-awake.ts",
  reporter: [["list"]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:8080",
    headless: true,
    screenshot: "only-on-failure",
    video: "retain-on-failure",
    trace: "on-first-retry",
    ignoreHTTPSErrors: true,
  },
  projects: [
    // 1. Log in once, write e2e/.auth/admin.json (see e2e/auth.setup.ts).
    { name: "setup", testMatch: /auth\.setup\.ts/ },
    // 2. Provision the Blocks-mode pages the specs author against, using that session.
    //    Runs against a COLD scaffold, which is the only kind CI builds.
    {
      name: "fixtures",
      testMatch: /fixtures\.setup\.ts/,
      use: { storageState: "e2e/.auth/admin.json" },
      dependencies: ["setup"],
    },
    // 3. The admin lists, FIRST — because they need a session that is still alive.
    //
    // `UserSession.sub` is the PRIMARY KEY (models/user_sessions.py): one session row per
    // user. The two specs in `SESSION_DESTROYING_SPECS` sign in as the same admin and one of
    // them deliberately signs out, so they supersede and then delete the shared `storageState`
    // token. Anything running after them holds a dead cookie — and it does not look like an
    // auth failure: GET /api/tags is PUBLIC, so reads keep returning 200 while writes 401, and
    // the create dialog closes as though it had succeeded.
    {
      name: "chromium-admin-lists",
      testMatch: /workbench-admin-lists\.spec\.ts/,
      use: { ...devices["Desktop Chrome"], storageState: "e2e/.auth/admin.json" },
      dependencies: ["fixtures"],
    },
    // 4. The rest of the suite — already signed in, with its fixtures in place.
    //
    // `video: "on"` IS SET HERE, ON THE PROJECT, and that is the second half of BACKLOG-0020.
    // Moving the session-destroying specs into their own project stops a `use` option deciding
    // whether AUTH runs first — but as long as some specs declare `video: "on"` and others do
    // not, Playwright still splits this project into two worker groups and still runs one whole
    // group before the other. Measured: with the a11y spec's `test.use` removed, the flip
    // exposed a DIFFERENT latent order-dependency (commerce-checkout's provisioning 404'd), so
    // the class was not closed, only its most expensive instance.
    //
    // Setting it at the project level makes every spec's resolved options IDENTICAL, so there
    // is exactly one group and the order is plain alphabetical — deterministic, and the same
    // whatever a new spec does or does not declare. A per-file `test.use({ video: "on" })` is
    // now redundant rather than wrong: it resolves to the same value, so it cannot split the
    // group. BP-5 wanted the screencast on everything anyway.
    {
      name: "chromium",
      testIgnore: [
        /workbench-admin-lists\.spec\.ts/,
        /viewport\.spec\.ts/,
        SESSION_SPEC_PATTERN,
        LEDGER_DATA_SPECS,
        /\.roles\.spec\.ts$/,
      ],
      use: {
        ...devices["Desktop Chrome"],
        ...viewportOverride,
        storageState: "e2e/.auth/admin.json",
        video: "on",
      },
      dependencies: ["chromium-admin-lists"],
    },
    // 5. NARROW and SHORT — the viewports nothing was ever measured at (BACKLOG-0004).
    //
    // Seven refinement cycles shipped without one measurement at a narrow width, and the
    // recorded reason was a TOOLING gap: `resize_window` does not move the viewport
    // (`outerHeight === innerHeight`), so every measurement was at one size. Promising to look
    // again does not fix a viewport that cannot be driven — but a Playwright context CAN be,
    // because the size is set on the context rather than asked of a window manager.
    //
    // TWO sizes, and the second is not an afterthought. Cycle four found a hero overlap
    // written as a `< 600px` override that reproduced at 1270 × 747, because the variable it
    // keyed on was viewport HEIGHT. A width-only pass would have missed it again.
    //
    // They run after `chromium` and before the session-destroying specs, so they hold a live
    // cookie for the admin surfaces — the chain is linear and declared, not emergent.
    {
      name: "chromium-narrow",
      testMatch: /viewport\.spec\.ts/,
      use: {
        ...devices["Desktop Chrome"],
        storageState: "e2e/.auth/admin.json",
        viewport: { width: 390, height: 844 },
        isMobile: false,
      },
      dependencies: ["chromium"],
    },
    {
      name: "chromium-short",
      testMatch: /viewport\.spec\.ts/,
      use: {
        ...devices["Desktop Chrome"],
        storageState: "e2e/.auth/admin.json",
        viewport: { width: 1280, height: 600 },
      },
      dependencies: ["chromium-narrow"],
    },
    // 6. LAST, BY DECLARATION — the specs that destroy the shared session (BACKLOG-0020).
    //
    // This project is the whole point of the story. Until it existed, these two ran last only
    // because Playwright partitions tests into worker groups by their `use` options, runs one
    // whole group before the other at `workers: 1`, and these two happen not to declare
    // `video: "on"` while most editor specs do. Nothing stated that, nothing enforced it, and
    // nothing checked it — and adding ONE spec without `video: "on"` that sorted early flipped
    // which group Playwright started with, turning 13 unrelated tests red with 401s in files
    // the author had never touched.
    //
    // `dependencies` is a real ordering guarantee rather than an emergent one, so a `use`
    // option can no longer decide whether the auth tests run first. New specs are free to
    // declare `video` or not on its merits — which is what it should always have been.
    //
    // THE CONFIG'S OWN RECORD, kept because it is still true: moving these last was tried once
    // before and turned `sliding-session:62` red — its idle logout stopped firing out of
    // position. That is why this lands with the spec re-run in this position rather than on the
    // assumption that ordering is free. Re-measured on a cold scaffold, 2026-08-06: green.
    // 5b. A PHONE, ON WEBKIT (BACKLOG-0141). Every project above is Desktop Chrome, and the
    // hero settle — which ships `preventDefault` on `touchmove` — had never once been run
    // under a touch on any engine, let alone the one that carries most phones. It froze
    // real iPhones for a month. `devices["iPhone 14"]` is WebKit with `hasTouch` and
    // `isMobile`, which is what makes `(pointer: coarse)` match and the coarse path run.
    //
    // Scoped to the hero specs, not the suite: the rest of the suite is admin surface that
    // has its own narrow-viewport pass above, and a full WebKit run is a separate decision
    // with its own cost. Widen the match when a second touch-sensitive surface exists.
    // BACKLOG-0393 is the second: the video gallery is a touch rail that opens a modal
    // <dialog> holding a cross-origin player, on the engine most phones carry.
    {
      name: "webkit-mobile",
      testMatch: PHONE_SPECS,
      use: {
        ...devices["iPhone 14"],
        storageState: "e2e/.auth/admin.json",
        video: "on",
      },
      dependencies: ["chromium-short"],
    },
    // 5c. A PHONE, ON CHROMIUM — the Android side of the same sequence. `devices["Pixel 7"]`
    // is desktop Chromium wearing a phone (412×839, dpr 2.625, touch, mobile UA), which is
    // honestly close to Android Chrome in a way the WebKit project is NOT close to Safari's
    // chrome: same Blink engine, no toolbar. Same spec set as `webkit-mobile`; the two
    // projects are named together in `e2e/mobile-projects.ts`.
    //
    // A REAL Android — Playwright's `_android` driver over ADB to a device or an Android
    // Studio emulator — is the only thing that gets a real collapsing address bar. It is a
    // separate script, not a project, and needs an SDK this machine does not have. Filed,
    // not built.
    {
      name: "chromium-mobile",
      testMatch: PHONE_SPECS,
      use: {
        ...devices["Pixel 7"],
        storageState: "e2e/.auth/admin.json",
        video: "on",
      },
      dependencies: ["webkit-mobile"],
    },
    {
      name: "chromium-session",
      testMatch: SESSION_SPEC_PATTERN,
      use: { ...devices["Desktop Chrome"], storageState: "e2e/.auth/admin.json" },
      dependencies: ["chromium-mobile"],
    },
    ...ledgerDataProject,
    ...roleProjects,
  ],
});
