import { expect, test, type Locator, type Page } from "@playwright/test";
import { expectNoSeriousA11yViolations } from "./axe";
import { selectActiveLine } from "./line-keys";

// BLOCKS-03 — the Section authoring surface, in a real browser against the running
// stack (DOD-1: keyboard-e2e + paste-corpus). Video ON for this file (story request:
// the felt experience is evidence). The pure model / sanitizer / href rule are
// proven exhaustively by the vitest unit suites (section-model / section-paste /
// href-client / block-stack); THIS proves the rendered surface wires them honestly:
// the line control, the bubble, the link field, keyboard parity, in-place editing,
// the arrange gesture, and the AC-11 save signifier — in the DOM the author touches.
//
// Requires the stack (E2E_BASE_URL, default :8080) with the standard admin seed —
// the same harness editor-pages-table.spec.ts uses. In Phase 1 this is run manually
// (framework-vs-instance CI: runtime e2e is gated until an instance is live).
test.use({ video: "on" });

// A non-home, reorder-safe page from the seed to author Blocks content on. The
// in-memory specs (no save) share this; the one PERSISTING spec uses its own page.
const SLUG = process.env.E2E_BLOCKS_SLUG ?? "about";
// QA-04 (DOD-4) — REMOVED: `ROUND_TRIP_SLUG`, which pointed at `our-story`. The only spec
// that used it was the round-trip test, deleted with PR #118's quarantine, so the constant
// had been dead ever since — and it was not merely dead but a trap: `our-story` is authored
// and republished by `blocks08-offsite-links`, so the next round-trip test added here would
// have landed on an occupied page and failed for a reason nobody would look for. A
// persisting spec added here takes its OWN page, provisioned in `e2e/fixtures.setup.ts`.

// ⌘ on macOS, Ctrl elsewhere — the editor binds both (metaKey || ctrlKey).
const MOD = process.platform === "darwin" ? "Meta" : "Control";

async function openBlocksMode(page: Page) {
  // Seed pages default to Blocks (content_mode server-default), so the Content tab renders
  // the block editor directly — no toggle flip needed. The Code|Blocks toggle now lives on
  // the Page tab's Pattern column (moved 2026-07-04); a code-mode test flips it there.
  await page.goto(`/workbench/${SLUG}/content`);
}

// Add a Section via the TWO-STEP add-panel (the "New Block" gesture, 2026-07-04): the
// outer `+` opens a SidePanel titled "New block"; picking the "Section" leaf choice
// creates it and closes the panel. `opener` targets a specific slot's New Block button
// (default: the first, the top-of-stack slot).
async function addSection(page: Page, opener?: Locator) {
  await (
    opener ?? page.getByRole("button", { name: /\+\s*panel/i }).first()
  ).click();
  await page.getByRole("button", { name: /^section/i }).click();
}

// Select the whole active line via keyboard (`selectActiveLine`, e2e/line-keys.ts: Home → Shift+End,
// or ⌘← → ⇧⌘→ on a Mac, where Home/End scroll instead). This is a deterministic selection gesture that
// drives the SAME selectionchange → bubble path a real mouse drag does. (We use keyboard here, not
// Playwright's dblclick(), because Playwright's synthetic double-click does not trigger native
// word-selection inside a contentEditable — a harness limitation, not a product one: a real human
// double-click AND a real mouse drag both select and raise the bubble, verified by hand on :8080.
// Pointer parity PQ-10 is satisfied; this keeps the assertion stable.)

test.describe("Section authoring surface — Blocks mode", () => {
  test.beforeEach(async ({ page }) => {
    // Generous per-test budget: a slow server under video-recording load can push a
    // single test past the 30s default; 90s gives it room without masking hangs.
    // (The sign-in preamble that used to dominate this budget is gone — the suite
    // authenticates once in e2e/auth.setup.ts.)
    test.setTimeout(90000);
    // Establish the origin before touching sessionStorage. Do NOT remove this goto:
    // a fresh context starts on about:blank, where `sessionStorage` throws
    // SecurityError ("Access is denied for this document"). The old per-test login()
    // happened to navigate first and masked this; the suite now arrives already
    // authenticated (e2e/auth.setup.ts), so the navigation has to be explicit.
    await page.goto("/");
    // Clear any persisted form draft (the 401-restore sessionStorage cache) left by a
    // sibling test, so each test authors against the SAVED page, not a prior test's
    // in-progress draft — these specs share the `about` seed page and the draft cache
    // would otherwise leak in-memory blocks between them. The draft cache has its own
    // coverage; here it must not contaminate the authoring assertions. Must happen
    // BEFORE the editor loads, hence here rather than after openBlocksMode.
    await page.evaluate(() => window.sessionStorage.clear());
    await openBlocksMode(page);
  });

  // RESTORED 2026-08-04 (John). This asserts a SECURITY property of the block editor —
  // the surface that takes untrusted author input onto a public page. It came back ahead
  // of the rest of its quarantine bucket because the others cost coverage; this one cost
  // a posture. Nothing else asserts it end-to-end.
  test("AC-3 — typing literal <b>hi</b> stores escaped characters, not a bold run", async ({
    page,
  }) => {
    await addSection(page);
    const line = page.locator(".tlr-sec-line-text").first();
    await line.click();
    await page.keyboard.type("<b>hi</b>");
    // The literal text is present; no <strong> was produced (no escape hatch).
    await expect(line).toHaveText("<b>hi</b>");
    await expect(line.locator("strong")).toHaveCount(0);
  });

  // RESTORED 2026-08-04 (John). This asserts a SECURITY property of the block editor —
  // the surface that takes untrusted author input onto a public page. It came back ahead
  // of the rest of its quarantine bucket because the others cost coverage; this one cost
  // a posture. Nothing else asserts it end-to-end.
  test("AC-6 — link field refuses javascript: with an own-UI error; commits a safe href", async ({
    page,
  }) => {
    await addSection(page);
    // Links live only in a paragraph (the bubble is paragraph-only) — author one.
    await page
      .getByRole("button", { name: /\+\s*paragraph/i })
      .first()
      .click();
    const line = page.locator("p.tlr-sec-line-text").first();
    await line.click();
    await page.keyboard.type("click here");
    await selectActiveLine(page); // selects the run → bubble
    await page.getByRole("button", { name: /^link$/i }).click();
    const field = page.getByRole("textbox", { name: /link url/i });
    await field.fill("javascript:alert(1)");
    await field.press("Enter");
    // Refused in-editor with the verbatim server message (FORMS-02 own-UI error).
    await expect(page.getByRole("alert")).toContainText(
      /https:\/\/ or a site-relative path/i,
    );
    // A safe href commits and the run becomes a styled link span (not navigable).
    await field.fill("/services");
    await field.press("Enter");
    await expect(line.locator(".tlr-sec-link")).toHaveAttribute(
      "data-href",
      "/services",
    );
  });

  // RESTORED 2026-08-04 (John). This asserts a SECURITY property of the block editor —
  // the surface that takes untrusted author input onto a public page. It came back ahead
  // of the rest of its quarantine bucket because the others cost coverage; this one cost
  // a posture. Nothing else asserts it end-to-end.
  test("AC-2 — pasting a rich fragment flattens to allowed nodes only", async ({
    page,
  }) => {
    await addSection(page);
    const line = page.locator(".tlr-sec-line-text").first();
    await line.click();
    // Inject a hostile/rich clipboard payload and dispatch a real paste event.
    await line.evaluate((el) => {
      const html =
        "<h1>Big</h1><p><em>italic</em> and <b>bold</b> and " +
        '<span style="color:red">red</span></p><script>alert(1)</script>' +
        "<ul><li>one</li></ul>";
      const dt = new DataTransfer();
      dt.setData("text/html", html);
      dt.setData("text/plain", "fallback");
      el.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: dt,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    // The script body never survives; no <h1>; italic/color carry no mark; bold did.
    const editor = page.locator(".tlr-sec-editor").first();
    await expect(editor).not.toContainText("alert(1)");
    await expect(editor.locator("h1")).toHaveCount(0);
    await expect(editor.locator("strong")).toHaveText(/bold/);
    // Every line is a p/h2/h3 — never a list/heading-1 node.
    const tags = await editor
      .locator(".tlr-sec-line-text")
      .evaluateAll((els) => els.map((e) => e.tagName.toLowerCase()));
    for (const t of tags) expect(["p", "h2", "h3"]).toContain(t);
  });

  // RESTORED 2026-08-06 (BACKLOG-0018). Deleted with the quarantine in PR #118 — the
  // right call for a `test.fixme`, which protects nothing while still costing CI time
  // to skip, but it took the automated WCAG net for this surface with it. The headline
  // number improved (53 → 14 skips) and hid a real regression: after that PR, nothing
  // in a browser asserted PQ-6 on the editor at all.
  //
  // Reinstated as ONE scan per surface rather than the several near-duplicate nets that
  // were deleted (Jen's standard — risk coverage per test, not test count). The risk
  // here is the PROSE-AUTHORING controls: the empty-line placeholder, the selection
  // bubble, and the link field's own-UI error. All three are mounted before the scan so
  // it sees the surface as an author does, not an empty shell that would pass by having
  // nothing to fail on.
  test("a11y — the prose-authoring surface has no serious WCAG 2.1 AA violation", async ({
    page,
  }) => {
    await addSection(page);
    // Formatting is gated to <p> (the C model), so the bubble and link field only
    // exist on a paragraph line.
    await page
      .getByRole("button", { name: /\+\s*paragraph/i })
      .first()
      .click();
    const line = page.locator("p.tlr-sec-line-text").first();

    // 1) The empty "Write…" prompt on the active line.
    await line.click();
    await expect(line).toHaveAttribute("data-placeholder", "Write…");

    // 2) The selection bubble (Bold · Link).
    await page.keyboard.type("link me");
    await selectActiveLine(page);
    await expect(
      page.getByRole("toolbar", { name: /text formatting/i }),
    ).toBeVisible();

    // 3) The link field, open, with its own-UI error surface showing — the error state
    //    is a distinct set of colours and roles from the resting field, so scanning
    //    only the resting one would leave the state an author actually sees unchecked.
    await page.getByRole("button", { name: /^link$/i }).click();
    const field = page.getByRole("textbox", { name: /link url/i });
    await expect(field).toBeVisible();
    await field.fill("javascript:alert(1)");
    await field.press("Enter");
    await expect(page.getByRole("alert")).toBeVisible();

    // Scoped to the editor: this asserts the authoring controls, not unrelated page
    // chrome that other specs own. axe is a NET, not a guarantee (see e2e/axe.ts) —
    // it cannot see keyboard operability or focus order, which stay their own specs.
    await expectNoSeriousA11yViolations(page, ".tlr-sec-editor");
  });
});
