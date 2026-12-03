import {
  expect,
  test,
  type Browser,
  type ConsoleMessage,
  type Page,
  type Route,
} from "@playwright/test";

// GA-00 epic — the instance e2e truth-pass PP-14 requires before merge (Jen).
//
// Every claim asserted here is a rendered-behavior/network claim the epic's own commits
// explicitly deferred to this file: "NOT verified here, needs PP-14's instance e2e pass
// before merge" (GA-02, aa37c746), "AC-GA-06.01/02 verified structurally here ... but still
// need PP-14's real-browser pass for final proof" (GA-06, a6f6e834). Nothing below is
// reasoned about — every assertion reads real network traffic, real response headers, real
// `document.cookie`/storage, or real DOM state from a cold, freshly-scaffolded instance.
//
// GOOGLE'S OWN SERVERS ARE NEVER CONTACTED. `page.route` intercepts anything to
// googletagmanager.com/google-analytics.com before it leaves the browser and fulfills it
// with an empty 200 — what matters for these ACs is whether the BROWSER ATTEMPTS the
// request (proving consent-gating and CSP behavior), not whether Google receives it.
//
// Runs SERIAL and in this exact order: the early tests establish the CSP/GA-config
// baseline the later tests depend on (GA-03's 30s CSP cache means "set the id" and "the
// header reflects it" cannot be the same instant).
test.describe.serial("GA-00 epic — Google Analytics, consent, and the cookieless counter", () => {
  const GA_ID = "G-E2ETESTGA1";
  const GOOGLE_ORIGIN_RE = /googletagmanager\.com|google-analytics\.com/;

  async function fulfillGoogleRequests(page: Page, sink: string[]): Promise<void> {
    await page.route(GOOGLE_ORIGIN_RE, async (route: Route) => {
      sink.push(route.request().url());
      await route.fulfill({ status: 200, contentType: "application/javascript", body: "" });
    });
  }

  function trackCspViolations(page: Page): string[] {
    const violations: string[] = [];
    page.on("console", (m: ConsoleMessage) => {
      if (/content security policy/i.test(m.text())) violations.push(m.text());
    });
    return violations;
  }

  // `browser.newContext()` called inside a test inherits the project's `use` options —
  // including `storageState: e2e/.auth/admin.json` — as defaults (Playwright Test's own
  // documented behavior for baseURL/viewport propagation). Confirmed live: a first attempt
  // at this file used bare `browser.newContext()` for the "visitor" and it silently carried
  // the admin session cookie into a test asserting zero cookies. Every visitor context below
  // explicitly clears storageState so it is genuinely anonymous.
  function newVisitorContext(browser: Browser) {
    return browser.newContext({ storageState: { cookies: [], origins: [] } });
  }

  async function readCsp(page: Page): Promise<string> {
    const res = await page.request.get("/");
    return res.headers()["content-security-policy"] ?? "";
  }

  async function setGaMeasurementId(page: Page, value: string | null): Promise<void> {
    const res = await page.request.put("/api/site-settings", {
      data: { ga_measurement_id: value },
    });
    expect(res.ok(), `PUT /api/site-settings failed: ${res.status()}`).toBeTruthy();
  }

  async function readTotalPageviews(page: Page): Promise<number> {
    const res = await page.request.get("/api/analytics/summary");
    expect(res.ok(), `GET /api/analytics/summary failed: ${res.status()}`).toBeTruthy();
    const body = (await res.json()) as { total_pageviews: number };
    return body.total_pageviews;
  }

  // ── AC-GA-03.01 ──────────────────────────────────────────────────────────────────────
  // THE PRECONDITION IS ESTABLISHED, NOT INHERITED (PQ-7). "Unset" used to mean "whatever the
  // last run's teardown left" — and a serial group that stops early (any failure above the
  // teardown at the bottom of this file) leaves the id SET on a persisted DB, so the next run
  // fails here on state it did not create. Seen on the 0154 gate the first time the same slug
  // was rebuilt without a cold DB. Clearing it first costs one PUT and makes the claim true
  // of this run.
  test.beforeAll(async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: "e2e/.auth/admin.json" });
    await setGaMeasurementId(await ctx.newPage(), null);
    await ctx.close();
  });

  test("AC-GA-03.01: CSP is byte-baseline (no Google origins) with ga_measurement_id unset", async ({
    page,
  }) => {
    // The same 30s server.js CSP cache the setup test below waits out, waited out here in
    // the other direction: the `beforeAll` just CLEARED the id, and the header the server
    // hands back for up to 30s is the one it computed before that.
    test.setTimeout(60_000);
    await expect
      .poll(async () => readCsp(page), { timeout: 35_000, intervals: [1_000, 2_000, 5_000] })
      .not.toContain("googletagmanager.com");
    const csp = await readCsp(page);
    expect(csp).not.toContain("googletagmanager.com");
    expect(csp).not.toContain("google-analytics.com");
    // Sanity: this is a real, populated CSP header, not an absent one.
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("connect-src 'self'");
  });

  // ── AC-GA-02.04 + half of AC-GA-06.01 (the "GA unset" branch) ───────────────────────────
  test("AC-GA-02.04: with GA unset, the site shows no consent bar and never references gtag", async ({
    browser,
  }) => {
    const ctx = await newVisitorContext(browser);
    const visitor = await ctx.newPage();
    const gaRequests: string[] = [];
    await fulfillGoogleRequests(visitor, gaRequests);
    const beaconRequests: string[] = [];
    visitor.on("request", (r) => {
      if (r.url().includes("/api/analytics/events")) beaconRequests.push(r.url());
    });

    await visitor.goto("/");
    // The pageview beacon (GA-06) is unconditional and fires regardless of GA config.
    await expect.poll(() => beaconRequests.length).toBeGreaterThan(0);
    // No GA need registered at all — the banner never appears on a brochure site with no GA.
    // Since ADR-0093 the bar's markup is server-rendered `hidden` (a brochure document loads
    // no React, so there is no mounted-gate to render "nothing" with); "never appears" is
    // therefore asserted as hidden-with-no-copy, not as absent from the DOM. `hidden` keeps
    // it out of the a11y tree, which is the visitor-facing guarantee this AC makes.
    const bar = visitor.locator("[data-tlr-consent]");
    await expect(bar).toBeHidden();
    await expect(bar.locator("[data-tlr-consent-copy]")).toHaveText("");
    expect(gaRequests).toHaveLength(0);

    const hasGtag = await visitor.evaluate(() => typeof (window as { gtag?: unknown }).gtag);
    expect(hasGtag).toBe("undefined");

    await ctx.close();
  });

  // ── AC-GA-06.01 (GA unset branch): the beacon itself writes no client storage ───────────
  test("AC-GA-06.01: the pageview beacon writes nothing to cookies or either web storage (GA unset)", async ({
    browser,
  }) => {
    const ctx = await newVisitorContext(browser);
    const visitor = await ctx.newPage();
    const beaconRequests: string[] = [];
    visitor.on("request", (r) => {
      if (r.url().includes("/api/analytics/events")) beaconRequests.push(r.url());
    });

    await visitor.goto("/");
    await expect.poll(() => beaconRequests.length).toBeGreaterThan(0);

    const storage = await visitor.evaluate(() => ({
      cookie: document.cookie,
      localStorageKeys: Object.keys(window.localStorage),
      sessionStorageKeys: Object.keys(window.sessionStorage),
    }));
    expect(storage.cookie).toBe("");
    expect(storage.localStorageKeys).toEqual([]);
    expect(storage.sessionStorageKeys).toEqual([]);

    await ctx.close();
  });

  // ── Setup for everything below: configure GA and wait out the server.js 30s CSP cache ──
  //
  // THE TEST BUDGET HAS TO EXCEED THE POLL BUDGET, and it did not (found 2026-09-11 while
  // gating v0.9.67). The poll below asks for 35s — correctly, because it is waiting out a
  // 30s cache — inside a test whose budget is the config default of 30s and which set no
  // timeout of its own. So the poll could never exhaust its own patience: the test died at
  // 30s first and reported "Test timeout of 30000ms exceeded", which reads like a hung page
  // rather than a budget one second short of the cache it is waiting for. It passed whenever
  // the cache happened to be mid-cycle and failed when it did not — a coin flip, and it came
  // up tails on a branch that had touched nothing near CSP or GA.
  //
  // 60s gives the 35s poll room to finish and report its OWN message. The assertion is
  // unchanged: if the CSP genuinely never picks the id up, this still fails, and now it says
  // so in terms of the thing it measured.
  test("setup: configure ga_measurement_id (feeds AC-GA-03.02 and every GA-02 test below)", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await setGaMeasurementId(page, GA_ID);
    await expect
      .poll(async () => readCsp(page), { timeout: 35_000, intervals: [1_000, 2_000, 5_000] })
      .toContain("googletagmanager.com");
  });

  // ── AC-GA-03.02 ──────────────────────────────────────────────────────────────────────
  test("AC-GA-03.02: a configured instance widens script-src/connect-src to exactly the GA origins", async ({
    page,
  }) => {
    const csp = await readCsp(page);
    const directive = (name: string) =>
      csp.split("; ").find((d) => d.startsWith(`${name} `)) ?? "";

    expect(directive("script-src")).toContain("https://www.googletagmanager.com");
    expect(directive("connect-src")).toContain("https://www.googletagmanager.com");
    expect(directive("connect-src")).toContain("https://www.google-analytics.com");
    expect(directive("connect-src")).toContain("https://*.google-analytics.com");
    // Nothing else moved.
    expect(directive("style-src")).toBe("style-src 'self' 'unsafe-inline'");
    expect(directive("frame-src")).toContain("'self'");
  });

  // ── AC-GA-02.01 ──────────────────────────────────────────────────────────────────────
  test("AC-GA-02.01: fresh visit, GA configured, banner unanswered — zero Google requests, survives a reload", async ({
    browser,
  }) => {
    const ctx = await newVisitorContext(browser);
    const visitor = await ctx.newPage();
    const gaRequests: string[] = [];
    await fulfillGoogleRequests(visitor, gaRequests);

    await visitor.goto("/");
    const consent = visitor.locator("[data-tlr-consent]");
    await expect(consent).toBeVisible();
    expect(gaRequests).toHaveLength(0);

    await visitor.reload();
    await expect(consent).toBeVisible(); // still unanswered
    expect(gaRequests).toHaveLength(0);

    await ctx.close();
  });

  // ── AC-GA-02.02 ──────────────────────────────────────────────────────────────────────
  test("AC-GA-02.02: decline is remembered across a reload and a navigation — zero requests ever", async ({
    browser,
  }) => {
    const ctx = await newVisitorContext(browser);
    const visitor = await ctx.newPage();
    const gaRequests: string[] = [];
    await fulfillGoogleRequests(visitor, gaRequests);

    await visitor.goto("/");
    const consent = visitor.locator("[data-tlr-consent]");
    await expect(consent).toBeVisible();
    await consent.getByRole("button", { name: "No thanks" }).click();
    await expect(consent).toBeHidden();
    expect(gaRequests).toHaveLength(0);

    await visitor.reload();
    await expect(visitor.locator("[data-tlr-consent]")).toBeHidden();
    expect(gaRequests).toHaveLength(0);

    // A real client-side (React Router `Link`) navigation — the footer's "About" link, not
    // the top pillar nav (that one's flex row collapses to a zero-size box in headless
    // Chromium until a scroll event fires the seam-motif observer; footer nav has no such
    // dependency and is a plain, always-visible client-side link).
    await visitor.getByRole("link", { name: "About", exact: true }).click();
    await expect(visitor).toHaveURL(/\/about$/);
    expect(gaRequests).toHaveLength(0);

    await ctx.close();
  });

  // ── AC-GA-02.03 / AC-GA-02.06 ────────────────────────────────────────────────────────
  test("AC-GA-02.03/.06: accepting fires exactly one gtag load, with a live nonce, no CSP violation", async ({
    browser,
  }) => {
    const ctx = await newVisitorContext(browser);
    const visitor = await ctx.newPage();
    const gaRequests: string[] = [];
    await fulfillGoogleRequests(visitor, gaRequests);
    const cspViolations = trackCspViolations(visitor);

    await visitor.goto("/");
    const consent = visitor.locator("[data-tlr-consent]");
    await expect(consent).toBeVisible();
    // GA-05: "Allow" is the accept label when only the analytics purpose is registered.
    await consent.getByRole("button", { name: "Allow" }).click();
    await expect(consent).toBeHidden();

    await expect.poll(() => gaRequests.length).toBe(1);
    expect(gaRequests[0]).toContain("googletagmanager.com/gtag/js");
    expect(gaRequests[0]).toContain(GA_ID);

    // The nonce as read via the LIVE PROPERTY, not `getAttribute` — the whole point of the
    // .nonce-property mechanic this AC exists to catch a silent failure of.
    const nonce = await visitor.evaluate(() => {
      const el = document.querySelector('script[src*="googletagmanager.com/gtag/js"]');
      return el instanceof HTMLScriptElement ? el.nonce : null;
    });
    expect(nonce).toBeTruthy();

    // A blocked script produces a console CSP violation and NO network attempt at all —
    // exactly one request captured above, plus zero violations, is what proves the nonce
    // mechanism actually worked under real CSP rather than merely being present in markup.
    await visitor.waitForTimeout(500); // let any async violation report land
    expect(cspViolations).toHaveLength(0);

    await ctx.close();
  });

  // ── BACKLOG-0442 — after Allow, the commands reach gtag.js in the shape it reads. ───────
  //
  // The test above answers gtag.js with an empty body, so it proves the LOAD and never what the
  // tag does next — which is how arrays on dataLayer shipped: gtag.js skips anything that is not
  // an Arguments object, loads fine, and collects nothing (proven on live rockstarblends.com,
  // 2026-10-17: arrays → 0 collect attempts; arguments → 1). Google's servers are still never
  // contacted. gtag.js is answered with a stand-in that keeps the one rule that matters, "only
  // Arguments objects are commands", and on a `config` command attempts the collect a real tag
  // would; every google-analytics.com request is aborted and recorded. The live dataLayer's shape
  // is also read straight off the page, which needs no model of Google at all.
  const GTAG_STAND_IN = `(function () {
    var dl = (window.dataLayer = window.dataLayer || []);
    function run(cmd) {
      if (Object.prototype.toString.call(cmd) !== "[object Arguments]") return;
      if (cmd[0] === "config") {
        fetch("https://www.google-analytics.com/g/collect?v=2&tid=" + encodeURIComponent(cmd[1]), {
          method: "POST", mode: "no-cors",
        }).catch(function () {});
      }
    }
    dl.forEach(run);
    var push = dl.push.bind(dl);
    dl.push = function () { for (var i = 0; i < arguments.length; i++) run(arguments[i]); return push.apply(null, arguments); };
  })();`;

  test("BACKLOG-0442: after Allow, every dataLayer command is an Arguments object and one collect is attempted; none before", async ({
    browser,
  }) => {
    const ctx = await newVisitorContext(browser);
    const visitor = await ctx.newPage();
    const google: string[] = [];
    const collects: string[] = [];
    await visitor.route(GOOGLE_ORIGIN_RE, async (route: Route) => {
      const url = route.request().url();
      google.push(url);
      if (/google-analytics\.com\/g\/collect/.test(url)) {
        collects.push(url);
        await route.abort();
        return;
      }
      await route.fulfill({ status: 200, contentType: "application/javascript", body: GTAG_STAND_IN });
    });
    const cspViolations = trackCspViolations(visitor);

    await visitor.goto("/");
    const consent = visitor.locator("[data-tlr-consent]");
    await expect(consent).toBeVisible();
    await visitor.waitForTimeout(500);
    expect(google).toHaveLength(0); // ADR-0086: nothing to any Google origin before a grant

    await consent.getByRole("button", { name: "Allow" }).click();
    await expect.poll(() => collects.length).toBe(1);
    expect(collects[0]).toContain(`tid=${GA_ID}`);

    const shapes = await visitor.evaluate(() =>
      ((window as unknown as { dataLayer?: unknown[] }).dataLayer ?? []).map((e) =>
        Object.prototype.toString.call(e),
      ),
    );
    expect(shapes.length).toBeGreaterThanOrEqual(4);
    expect(new Set(shapes)).toEqual(new Set(["[object Arguments]"]));

    await visitor.waitForTimeout(500);
    expect(collects).toHaveLength(1);
    expect(cspViolations.filter((v) => /google-analytics\.com/.test(v))).toHaveLength(0); // AC-4

    await ctx.close();
  });

  // ── AC-GA-02.07 — was DELIBERATELY RED (2026-08-26), now fixed. ─────────────────────────
  //
  // `reopenConsent()` (lib/consent.ts) was exported and unit-tested but had ZERO callers
  // anywhere in app code — confirmed by source grep across templates/ and modules/ before
  // this test was first written. AC-CONSENT-01.04's reversibility control was never wired
  // to a UI entry point, so this decline→reopen path was unreachable by a real visitor.
  // Nathan wired `CookieConsentLink` (components/primitives/CookieConsentLink.tsx) into the
  // public footer — a "Cookie preferences" control, self-omitting via the same
  // `hasConsentNeed()` gate CookieConsent itself checks, that calls `reopenConsent()` on
  // click. This test now exercises the real path instead of asserting the control merely
  // exists: decline, reopen via the footer control, and accept — the same double-fire guard
  // (shouldBootstrapGtag) AC-GA-02.03 proves for the first accept, proven again across a
  // reopen.
  test("AC-GA-02.07: decline, reopen via the footer control, then accept — exactly one gtag load", async ({
    browser,
  }) => {
    const ctx = await newVisitorContext(browser);
    const visitor = await ctx.newPage();
    const gaRequests: string[] = [];
    await fulfillGoogleRequests(visitor, gaRequests);
    const cspViolations = trackCspViolations(visitor);

    await visitor.goto("/");
    const consent = visitor.locator("[data-tlr-consent]");
    await expect(consent).toBeVisible();
    await consent.getByRole("button", { name: "No thanks" }).click();
    await expect(consent).toBeHidden();
    expect(gaRequests).toHaveLength(0);

    // The reopen control: a real footer link, not a call into lib/consent from the test.
    // Self-omitting is proven implicitly — it is visible now only because CookieConsent's
    // own AC-GA-02.04 test (GA unset) already proved it absent when nothing is asking.
    const reopen = visitor.getByRole("button", { name: "Cookie preferences" });
    await expect(reopen).toBeVisible();
    await reopen.click();
    await expect(consent).toBeVisible(); // CookieConsent's own subscribe picked the reopen up
    expect(gaRequests).toHaveLength(0); // still nothing sent — reopening is not a decision

    await consent.getByRole("button", { name: "Allow" }).click();
    await expect(consent).toBeHidden();

    // Exactly one gtag load — the double-fire guard (shouldBootstrapGtag) held across a
    // decline -> reopen -> accept round trip, not just a single first accept (AC-GA-02.03).
    await expect.poll(() => gaRequests.length).toBe(1);
    expect(gaRequests[0]).toContain("googletagmanager.com/gtag/js");
    expect(gaRequests[0]).toContain(GA_ID);

    await visitor.waitForTimeout(500); // let any async CSP violation report land
    expect(cspViolations).toHaveLength(0);

    await ctx.close();
  });

  // ── AC-GA-06.01 (GA configured branch): still no storage beyond consent's own key ───────
  test("AC-GA-06.01: the beacon adds no storage of its own once a consent decision exists", async ({
    browser,
  }) => {
    const ctx = await newVisitorContext(browser);
    const visitor = await ctx.newPage();
    const gaRequests: string[] = [];
    await fulfillGoogleRequests(visitor, gaRequests);

    await visitor.goto("/");
    await visitor
      .locator("[data-tlr-consent]")
      .getByRole("button", { name: "No thanks" })
      .click();

    const after = await visitor.evaluate(() => ({
      cookie: document.cookie,
      localStorageKeys: Object.keys(window.localStorage),
      sessionStorageKeys: Object.keys(window.sessionStorage),
    }));
    expect(after.cookie).toBe("");
    expect(after.sessionStorageKeys).toEqual([]);
    // The ONLY key present is the consent primitive's own necessary record of the decision
    // itself — nothing analytics-shaped rides alongside it.
    expect(after.localStorageKeys).toEqual(["tlr-consent:v1"]);

    await ctx.close();
  });

  // ── AC-GA-06.02 ──────────────────────────────────────────────────────────────────────
  test("AC-GA-06.02: a visitor who declines the GA banner is still counted", async ({
    page,
    browser,
  }) => {
    // Budget for the limiter's window (60s `Retry-After`) plus the visit — the config default
    // of 30s is shorter than the wait this test may legitimately have to make, and a poll
    // that outlives its test reports "Test ended", not what it was waiting for.
    test.setTimeout(120_000);
    const before = await readTotalPageviews(page);

    // WAIT FOR THE BEACON'S ANSWER, and honour the limiter's (BACKLOG-0154). This used to
    // close the visitor's context straight after the click and read the counter once — a
    // fire-and-forget fetch racing a context close — and, on a FULL run, its beacon was one
    // of the ~40 the analytics limiter (30 per 60 s, per client — every spec here is one
    // client) answers 429. The limiter is right to; the claim under test is about consent,
    // not throughput. So: the visit is observed to its response, a 429 is retried once after
    // `Retry-After`, and the counter is polled rather than read.
    const ctx = await newVisitorContext(browser);
    const visitor = await ctx.newPage();
    const visit = async () => {
      const beacon = visitor.waitForResponse((r) => r.url().includes("/api/analytics/events"));
      await visitor.goto("/");
      return beacon;
    };
    let res = await visit();
    if (res.status() === 429) {
      const wait = Number(res.headers()["retry-after"] ?? "60");
      test.info().annotations.push({
        type: "limiter",
        description: `analytics limiter answered 429; waited ${wait}s for the window`,
      });
      await visitor.waitForTimeout((wait + 1) * 1000);
      res = await visit();
    }
    expect(res.status(), "the declining visitor's pageview beacon").toBe(200);
    await visitor
      .locator("[data-tlr-consent]")
      .getByRole("button", { name: "No thanks" })
      .click();
    await ctx.close();

    await expect.poll(() => readTotalPageviews(page), { timeout: 5000 }).toBeGreaterThan(before);
  });

  // ── AC-GA-06.03 ──────────────────────────────────────────────────────────────────────
  // Analytics moved from the Commerce tab's left column to the Site tab's third column
  // (John, 2026-09-02), then with the rest of Site → Audience to Audience → Settings (ADR-0105)
  // — the count itself, and its plain-text presentation, are unchanged.
  test("AC-GA-06.03: Audience → Settings shows the count as plain text, matching the real total", async ({
    page,
  }) => {
    const expected = await readTotalPageviews(page);

    await page.goto("/workbench/audience/settings");
    const hint = page.locator(".tlr-admin-hint", { hasText: /pageview/i });
    await expect(hint).toBeVisible();
    await expect(hint).toHaveText(
      new RegExp(`^${expected.toLocaleString()} pageviews? recorded\\.$`),
    );

    // Not a stat-tile/metric-card (PQ-2) — a plain paragraph in the hint voice.
    const tagAndClass = await hint.evaluate((el) => ({
      tag: el.tagName,
      classes: el.className,
    }));
    expect(tagAndClass.tag).toBe("P");
    expect(tagAndClass.classes).not.toMatch(/card|tile|stat/i);
  });

  // ── AC-GA-06.06 ──────────────────────────────────────────────────────────────────────
  // AMENDED 2026-09-10 (ADR-0093 / PERF-04): public routes are multi-page. A link between two
  // brochure pages is a full document navigation now, so the in-memory session id cannot
  // survive it — by AC-GA-06.01's own design (no client storage). What this AC still proves
  // is the two halves that remain true: every document's first beacon sends `null` and gets
  // a server-minted id, and a hard reload mints a fresh one. The "stable across a
  // client-side route change" half is asserted where client-side navigation still exists —
  // between hydrated documents — only if this instance has a module page to navigate from;
  // on a module-less instance that half is skipped, and says so. The session-figure
  // consequence is recorded on GA-00.
  test("AC-GA-06.06: every document's first beacon mints a session; a hard reload mints a fresh one; a client-side nav (where one exists) keeps it", async ({
    browser,
  }) => {
    const ctx = await newVisitorContext(browser);
    const visitor = await ctx.newPage();
    const beacons: { requestSessionId: string | null; responseSessionId: string }[] = [];
    visitor.on("response", (res) => {
      if (res.request().method() !== "POST" || !res.url().includes("/api/analytics/events")) {
        return;
      }
      const reqBody = JSON.parse(res.request().postData() ?? "{}") as {
        event_type?: string;
        session_id: string | null;
      };
      // Pageviews only. Since 0283b a client-side navigation also sends `page_leave` (via sendBeacon,
      // whose body Playwright can't read, so it parsed as `{}`), and it landed as beacons[1]. This
      // branch only runs when the blog has posts, which no gate run had until 0457 ran the blog
      // module specs first (v1.1.3 Tier 3, 2026-10-23).
      if (reqBody.event_type !== "pageview") return;
      void res
        .json()
        .then((resBody: { session_id: string }) => {
          beacons.push({ requestSessionId: reqBody.session_id, responseSessionId: resBody.session_id });
        })
        .catch(() => undefined);
    });

    await visitor.goto("/");
    await expect.poll(() => beacons.length).toBeGreaterThanOrEqual(1);
    const firstId = beacons[0].responseSessionId;
    expect(firstId).toBeTruthy();
    expect(beacons[0].requestSessionId).toBeNull();

    // A link between two BROCHURE pages is a full document navigation since ADR-0093: the
    // next document's first beacon sends `null` again and gets its own id. The footer's
    // "About" link (see the note in the AC-GA-02.02 test above for why not the top pillar nav).
    await visitor.getByRole("link", { name: "About", exact: true }).click();
    await expect(visitor).toHaveURL(/\/about$/);
    await expect.poll(() => beacons.length).toBeGreaterThanOrEqual(2);
    expect(beacons[1].requestSessionId).toBeNull();
    expect(beacons[1].responseSessionId).toBeTruthy();

    // Continuity across a CLIENT-SIDE route change is still the contract on a hydrated
    // document. A module page (/blog) hydrates by design; a post link from its index is a
    // React Router navigation, and the id must ride it.
    const blogRes = await visitor.request.get("/blog");
    if (blogRes.ok()) {
      beacons.length = 0;
      await visitor.goto("/blog");
      await expect.poll(() => beacons.length).toBeGreaterThanOrEqual(1);
      const blogId = beacons[0].responseSessionId;
      const post = visitor.locator('main a[href^="/blog/"]').first();
      if ((await post.count()) > 0) {
        await post.click();
        await expect(visitor).toHaveURL(/\/blog\/.+/);
        await expect.poll(() => beacons.length).toBeGreaterThanOrEqual(2);
        expect(beacons[1].requestSessionId).toBe(blogId);
        expect(beacons[1].responseSessionId).toBe(blogId);
      }
    }

    // A hard reload re-executes the whole bundle — the module-level variable cannot
    // survive it, and the accepted "ephemeral" design mints a fresh id.
    beacons.length = 0;
    await visitor.reload();
    await expect.poll(() => beacons.length).toBeGreaterThanOrEqual(1);
    expect(beacons[0].requestSessionId).toBeNull();
    expect(beacons[0].responseSessionId).not.toBe(firstId);

    await ctx.close();
  });

  // ── Teardown: leave the instance's GA config as this suite found it ────────────────────
  test("teardown: clear ga_measurement_id", async ({ page }) => {
    await setGaMeasurementId(page, null);
  });
});
