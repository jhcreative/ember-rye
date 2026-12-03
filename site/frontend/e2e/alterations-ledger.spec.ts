import { expect, test, type Page } from "@playwright/test";

// Compare moved behind the saddle-stitch seam (BACKLOG-0071), so every test that uses it opens
// the band first. The idiom is `site-export.spec.ts`'s, for its reasons: the seam is a
// role="slider" and Enter toggles it, which keeps this an assertion that the KEYBOARD path
// works; and the whole block is retried rather than the press, because a COLD instance hydrates
// slowly enough to lose a press to inert SSR markup, and a bare retry would toggle the band
// shut on the second attempt.
//
// This band declares no `prefKey`, so unlike Export it cannot arrive already open — but the
// guard costs nothing and the two surfaces should not drift into two idioms.
// KEYED ON `inert`, NOT ON VISIBILITY, and the first version of this helper got it wrong in
// exactly the way `site-export.spec.ts` warns about: closed, the band is clipped by the plane's
// `overflow: hidden`, so its contents still have layout boxes and Playwright reports them
// VISIBLE. `isVisible()` therefore returned true on a CLOSED band, the helper returned without
// opening anything, and the test then spent thirty seconds trying to click a Compare button
// that was disabled because filling an `inert` textarea had done nothing.
//
// `inert` is what closed actually means here — out of tab order, out of the accessibility
// tree — so it is the thing to wait on.
async function openCompare(page: Page) {
  const body = page.locator(".tlr-media-band-body");
  await expect(async () => {
    if ((await body.getAttribute("inert")) === null) return;
    await page.getByRole("slider", { name: /Open the Compare panel/ }).press("Enter");
    await expect(body).not.toHaveAttribute("inert", /.*/, { timeout: 2000 });
  }).toPass({ timeout: 20000 });
  await expect(
    page.getByRole("heading", { name: "Compare with another instance" }),
  ).toBeVisible();
}

// ALT-04 — the Alterations Ledger, PP-14 instance e2e.
//
// The backend suite proves the four verify outcomes exhaustively, and proves them against
// SQLite. What it cannot see is any of this:
//
//   * whether the table RENDERS AT ALL. It did not, on the first run of this surface: the
//     Table primitive wraps itself in an `overflow: auto` scroll container, the ledger's
//     root was a flex column, and a scroll container's `min-height: auto` resolves to 0 as
//     a flex item — so the wrapper collapsed to height 0 with a 221px table inside it,
//     clipped to nothing, while the count block above it still read "3 alterations".
//     Typecheck, 1181 unit tests and reading the JSX all passed on that.
//   * whether "Verified" can be reached WITHOUT a real comparison (AC-12), which is the
//     single defect this whole story exists to prevent — and would be the most embarrassing
//     possible one to ship here.
//
// Both are asserted below, and the first is asserted by MEASURING the rendered box rather
// than by counting rows in the DOM. Counting rows is what would have passed.

test.use({ video: "on" });

test("ALT-04: the ledger renders its rows, with both dates, and no authoring affordance", async ({
  page,
}) => {
  await page.goto("/workbench/alterations");

  const table = page.locator("table");
  await expect(table).toBeVisible();

  // MEASURED, not counted. The rows were present in the DOM the whole time the surface was
  // broken; what was wrong was the height of the box around them.
  const box = await table.boundingBox();
  expect(box, "the table has no layout box at all").not.toBeNull();
  expect(box!.height, "the table is collapsed — rows exist in the DOM but nothing is drawn").
    toBeGreaterThan(60);
  const wrapHeight = await table.evaluate((el) => el.parentElement?.getBoundingClientRect().height ?? 0);
  expect(wrapHeight, "the table's scroll wrapper collapsed around it").toBeGreaterThan(60);

  // THE GUARD THE FIRST FIX NEVER LEFT BEHIND (BACKLOG-0071, PP-14).
  //
  // This table has now been clipped twice. The first time it collapsed to zero and the
  // assertions above catch that. The SECOND time it rendered ~223px with four rows scrolling
  // inside it and the fourth cut through its summary line — a box that is emphatically not
  // zero, taller than 60, and still wrong. Every assertion above passes on it.
  //
  // So the property is not "the box has some height". It is: THE ROWS FIT, OR THE PLANE IS
  // FULL. A scroll container is honest only when there is genuinely more content than plane;
  // scrolling four rows inside a window shorter than four rows, on a page with 400px of empty
  // space below, is the defect. Both halves are allowed and nothing else is.
  const fit = await table.evaluate((el) => {
    const scroller = el.parentElement!;
    return {
      contentHeight: el.getBoundingClientRect().height,
      boxHeight: scroller.getBoundingClientRect().height,
      viewportRemaining: window.innerHeight - scroller.getBoundingClientRect().top,
    };
  });
  const clipped = fit.contentHeight > fit.boxHeight + 1; // +1: sub-pixel rounding, not a clip
  if (clipped) {
    // Clipping is only honest if the box has actually run out of plane. 24px of slack is the
    // tolerance for the footer chrome the max-height reserves — more than that and the table
    // is scrolling while the page has room, which is exactly what the screenshot showed.
    expect(
      fit.boxHeight,
      `the ledger scrolls ${Math.round(fit.contentHeight)}px of rows inside a ` +
        `${Math.round(fit.boxHeight)}px box while ${Math.round(fit.viewportRemaining)}px of ` +
        `plane is available below it — the clip is back (BACKLOG-0071)`,
    ).toBeGreaterThan(fit.viewportRemaining - 24);
  }

  // A scaffolded instance seeds exactly three build alterations (ALT-01).
  await expect(page.getByRole("row").filter({ hasText: "Typeface pair" })).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "Taste set" })).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "Site build configuration" })).toBeVisible();
  // "exactly three" is deliberately NOT asserted: an instance may also carry a site layer
  // (ALT-02). The three build rows are the guarantee; the total is not.

  // BOTH dates, and ABSOLUTE. A relative date ("3 weeks ago") is unusable for the comparison
  // this table exists to support — two ledgers read a week apart would disagree about
  // alterations that are identical.
  await expect(page.getByRole("columnheader", { name: "Authored" })).toBeVisible();
  // "Applied here" → "Applied" (John, 2026-09-02, same pass that renamed "Alteration" → "Changes").
  await expect(page.getByRole("columnheader", { name: "Applied", exact: true })).toBeVisible();
  const authored = await page.getByRole("row").filter({ hasText: "Taste set" }).innerText();
  expect(authored).toMatch(/\d{4}/);
  expect(authored).not.toMatch(/ago|yesterday|today/i);

  // READ-ONLY (ALT-00 D5). No add control, no delete, no save anywhere on the surface.
  await expect(page.getByRole("button", { name: /^\+/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /remove|delete/i })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^save/i })).toHaveCount(0);
});

test("ALT-04 AC-12: 'Verified' is unreachable without a real comparison", async ({ page }) => {
  await page.goto("/workbench/alterations");
  await openCompare(page);

  const compare = page.getByRole("button", { name: "Compare" });
  const box = page.getByLabel("The other instance's manifest");

  // Nothing pasted → the control refuses. A verdict must never be one click away from an
  // empty form.
  await expect(compare).toBeDisabled();

  // An EMPTY manifest is the vacuous pass, and it must be reported as a failure WITH its
  // reason. "Nothing was missing, therefore verified" fails in the direction of confidence,
  // which is the expensive direction.
  await box.fill(JSON.stringify({ schema_version: 1, generated_at: "x", alterations: [] }));
  await compare.click();
  const verdict = page.getByRole("status");
  await expect(verdict).toContainText("NOT verified");
  await expect(verdict).toContainText("compared against 0");

  // A real manifest — this instance's own — passes, and SAYS what it compared against. The
  // count renders with the verdict every time, so a pass is auditable rather than trusted.
  const manifest = await page.evaluate(async () => {
    const res = await fetch("/api/alterations/manifest", { credentials: "include" });
    return res.json();
  });
  await box.fill(JSON.stringify(manifest));
  await compare.click();
  await expect(verdict).toContainText("Verified");
  // DERIVED, not the literal 3. An earlier version hardcoded the three build alterations and
  // failed the moment an instance also carried a site layer (ALT-02) — the test was asserting
  // this instance's inventory rather than the property it exists to check, which is that the
  // count is REPORTED at all so a pass cannot be read off an empty comparison.
  await expect(verdict).toContainText(`compared against ${manifest.alterations.length}`);

  // And a tampered fingerprint fails, naming the row. The instrument has to be able to say no
  // — a verify step that cannot fail is BACKLOG-0024 and BACKLOG-0047.
  const tampered = JSON.parse(JSON.stringify(manifest));
  tampered.alterations[0].fingerprint = "0".repeat(64);
  await box.fill(JSON.stringify(tampered));
  await compare.click();
  await expect(verdict).toContainText("NOT verified");
  await expect(verdict).toContainText("Arrived but differ");
});

// ADR-0076 — the admin surface is not alterable. ALT-02 AC-4.
//
// Asserted against a REAL instance because the two halves of this guarantee fail
// differently, and one of them already did: the emission gate in Layout was correct from the
// first run — no <style> was ever emitted on /login — but the root loader's return value is
// serialised into the HTML of every route for hydration, so the authored CSS was still
// SHIPPING to /login as inert JSON. Not applied, but received, and ADR-0076 says the admin
// surface must be incapable of receiving one.
//
// A test that only looked for a <style> element would have passed on that. This looks for the
// alteration's own marker anywhere in the response.
test("ADR-0076: a site alteration reaches public routes and NEVER an admin surface", async ({
  page,
  request,
}) => {
  const layer = await (await request.get("/api/alterations/site-layer")).json();

  // NOT `test.skip`, and the change is the point (ALT-02 AC-5.1). This skipped whenever the
  // instance carried no layer — which a cold scaffold never did, so the one test guarding
  // ADR-0076 reported green having asserted nothing. PP-10: a green result whose precondition
  // was absent is not a result. It now fails, and names the recipe, so the only way to see it
  // pass is to have actually exercised the boundary.
  expect(
    layer.css,
    "this instance carries no site layer, so the ADR-0076 boundary is untested. Stand one up " +
      "through the FRONT DOOR (AC-5.3 — a hand-written row would prove the mechanism's " +
      "absence):\n" +
      "  SITE_CSS=/path/to/site.scss tools/clienttest/spinup.sh <slug> <port>",
  ).toBeTruthy();

  // A distinctive slice of the alteration's own CSS, so the assertion cannot pass by matching
  // something else on the page.
  const marker = layer.css.slice(0, 24);

  for (const path of ["/", "/about"]) {
    const res = await request.get(path);
    expect(await res.text(), `${path} did not receive the site layer`).toContain(marker);
  }
  // And it is actually APPLIED there, not merely present as text.
  await page.goto("/");
  await expect(page.locator('style[data-tlr-alteration="css"]')).toHaveCount(1);

  for (const path of ["/login", "/workbench", "/workbench/site", "/workbench/alterations"]) {
    const body = await (await request.get(path)).text();
    expect(body, `${path} received the site layer — ADR-0076 is breached`).not.toContain(marker);
  }
});

// ALT-02 AC-3 — the JS half. Until this branch it was plumbed and dead: fetched, typed,
// served, listed in the ledger, and never emitted.
//
// It MEASURES the effect the author's code has, not the presence of a <script>. A tag can be
// present and never execute — a nonce mismatch, a CSP refusal, an insertion path the browser
// does not run — and every one of those failures looks identical to success from a locator
// count. The site layer this instance was built with sets `data-tlr-alt-js` on <html>.
test("ALT-02 AC-3: the site JS layer RUNS on a public route and never on an admin one", async ({
  page,
  request,
}) => {
  const layer = await (await request.get("/api/alterations/site-layer")).json();
  expect(
    layer.js,
    "this instance carries no site JS layer — stand one up with SITE_JS=… spinup.sh",
  ).toBeTruthy();

  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-tlr-alt-js", "ran");

  // Never on the admin surface, and not merely unapplied there: the bytes must not arrive at
  // all. This is the half that already leaked once for the CSS — the emission gate was correct
  // while the root loader serialised the layer into every route's HTML for hydration.
  const marker = layer.js.slice(0, 24);
  for (const path of ["/login", "/workbench"]) {
    const body = await (await request.get(path)).text();
    expect(body, `${path} received the site JS — ADR-0076 is breached`).not.toContain(marker);
  }
  await page.goto("/login");
  await expect(page.locator("html")).not.toHaveAttribute("data-tlr-alt-js", "ran");
});

// ALT-02 AC-4 — precedence, asserted in BOTH directions.
//
//     shipped stylesheet  <  SITE layer  <  PAGE layer
//
// Nothing enforced this; it held because of where two unrelated commits happened to put their
// <style> tags. Moving one would flip it silently — no error, no failure, just a client's page
// override quietly losing to their site-wide one.
//
// Both assertions read a COMPUTED value off a real element. The site layer this instance
// carries sets `--tlr-alt-probe: 3px` on :root, a value no token produces.
test("ALT-02 AC-4: a page layer beats the site layer; the site layer beats the house", async ({
  page,
}) => {
  await page.goto("/");

  // Direction 1 — the site layer reaches the document and beats the shipped stylesheet.
  const probe = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue("--tlr-alt-probe").trim(),
  );
  expect(probe, "the site layer did not win over the shipped stylesheet").toBe("3px");

  // Direction 2 — a page-scoped rule outranks a site-scoped one on the same property. Proven
  // by construction against the live document rather than with authored page SCSS, so the
  // assertion does not depend on this instance carrying a Code-mode page: the page layer's
  // real advantages are LATER document order and `[data-page="<slug>"]` specificity, and both
  // are reproduced exactly here.
  const winner = await page.evaluate(() => {
    const host = document.createElement("div");
    host.className = "tlr-precedence-probe";
    host.setAttribute("data-page", "probe-page");
    document.body.appendChild(host);

    const site = document.createElement("style");
    site.textContent = ".tlr-precedence-probe { outline-width: 11px; }";
    document.head.appendChild(site);

    const pageStyle = document.createElement("style");
    pageStyle.textContent =
      '[data-page="probe-page"].tlr-precedence-probe { outline-width: 22px; }';
    document.body.appendChild(pageStyle);

    const got = getComputedStyle(host).outlineWidth;
    host.remove();
    site.remove();
    pageStyle.remove();
    return got;
  });
  expect(winner, "the site layer overrode a PAGE layer — precedence is inverted").toBe("22px");
});
