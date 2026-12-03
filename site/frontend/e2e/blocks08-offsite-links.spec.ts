import { expect, test, type Page } from "@playwright/test";
import { expectNoSeriousA11yViolations } from "./axe";
import { trackConsoleErrors } from "./console";
import { selectActiveLine } from "./line-keys";

// BLOCKS-08 — PP-14 instance e2e (Jen). The vitest suites prove the pure
// render/model/href rules exhaustively; THIS proves the live DOM-selection surface
// honours them in a real browser against the running stack (:8080). The non-
// substitutable item is AC-6: the selection bubble must appear ONLY in a <p> and
// stay absent in an h2/h3 — a behaviour that exists only as a runtime selection +
// activeKey gate, invisible to unit tests. Video ON: the felt bubble behaviour is
// the evidence.
test.use({ video: "on" });

// In-memory authoring page (never saved) for the bubble/paste specs.
// `about` was the default here until 2026-09-10. It is authored in-memory rather than saved,
// but pointing a destructive spec at the single most common real-site slug is a trap waiting
// for the next person, and `fixtures.setup.ts` blanks it regardless. Namespaced, like
// `e2e-signup-editor` already is — that page exists for exactly this reason.
const SLUG = process.env.E2E_BLOCKS_SLUG ?? "e2e-blocks-authoring";
// The ONE page that persists + publishes (the AC-1/AC-2 public round-trip), kept off
// the shared in-memory page so it never pollutes the others.
// This one PERSISTS AND PUBLISHES, so it is the more dangerous of the two.
const RT_SLUG = process.env.E2E_BLOCKS_RT_SLUG ?? "e2e-blocks-roundtrip";

const MOD = process.platform === "darwin" ? "Meta" : "Control";

async function openBlocksMode(page: Page, slug: string) {
  // Seed pages default to Blocks — the Content tab renders the block editor directly
  // (the Code|Blocks toggle moved to the Page tab, 2026-07-04). No flip needed.
  await page.goto(`/workbench/${slug}/content`);
  await page.evaluate(() => window.sessionStorage.clear());
  await page.goto(`/workbench/${slug}/content`);
}

// Add a Section via the two-step "New Block" add-panel (2026-07-04): the outer `+`
// opens a SidePanel; the "Section" leaf choice creates it and closes the panel.
async function addSection(page: Page) {
  await page
    .getByRole("button", { name: /\+\s*panel/i })
    .first()
    .click();
  await page.getByRole("button", { name: /^section/i }).click();
}

// Remove any pre-existing BLOCKS (whole sections/images) so a spec authors from a
// clean stack. The block-level control is named "Remove block" (distinct from the
// in-section "Remove paragraph/subheading" spine control).
async function clearStack(page: Page) {
  for (let guard = 0; guard < 40; guard++) {
    const removers = page.getByRole("button", { name: /remove block/i });
    if ((await removers.count()) === 0) break;
    await removers.first().click();
  }
}

// Select the whole active line — drives the SAME selectionchange path a real mouse drag does
// (a Playwright synthetic dblclick does not word-select inside a contentEditable; verified by hand
// that mouse drag raises the bubble too). `selectActiveLine` lives in e2e/line-keys.ts: on a Mac
// Home/End scroll the pane instead of moving the caret.

const bubble = (page: Page) =>
  page.getByRole("toolbar", { name: /text formatting/i });
const linkField = (page: Page) =>
  page.getByRole("textbox", { name: /link url/i });

// Author a 3-element Section: h2 headline, h3 subheading, p paragraph (in that DOM
// order — line[0]=h2, line[1]=h3, line[2]=p). Returns the line locator.
async function authorThreeKinds(page: Page) {
  await addSection(page);
  const lines = page.locator(".tlr-sec-line-text");
  // line[0] is the born h2 headline.
  await lines.nth(0).click();
  await page.keyboard.type("My Headline");
  // + Subheading → an h3 after the headline.
  await page
    .getByRole("button", { name: /\+\s*subheading/i })
    .first()
    .click();
  await page.keyboard.type("My Subheading");
  // + Paragraph → a p after the subheading.
  await page
    .getByRole("button", { name: /\+\s*paragraph/i })
    .first()
    .click();
  await page.keyboard.type("A paragraph of body prose");
  // BACKLOG-0157 — every entry is addressable BY ITS SECTION, not by position: the section's
  // headline text is in each control's accessible name, kept in step as it is typed.
  await expect(page.getByLabel("Section paragraph — My Headline")).toBeVisible();
  await expect(page.getByLabel("Section subheading — My Headline")).toBeVisible();
  return lines;
}

test.describe("BLOCKS-08 — off-site links + paragraph-only formatting", () => {
  let consoleErrors: string[] = [];
  // Known-benign framework navigation noise (NOT from BLOCKS-08 code): React Router's
  // lazy route-manifest prefetch can intermittently fail its background fetch during a
  // multi-navigation run ("Failed to fetch manifest patches" from the jsx-runtime
  // bundle). It is a prefetch artifact, not an editor error, so it is filtered from the
  // "no NEW console errors" assertion — any error from our own code still trips it.
  test.beforeEach(async ({ page }) => {
    // Generous per-test budget: a slow server under video-recording load can push a
    // single test past the 30s default; 90s gives it room without masking hangs.
    // (The sign-in preamble that used to dominate this budget is gone — the suite
    // authenticates once in e2e/auth.setup.ts.)
    test.setTimeout(90000);
    // The shared tracker (e2e/console.ts) filters the prefetch noise described above and
    // the pageview beacon's own 429, once, for every spec that asserts a clean console.
    consoleErrors = trackConsoleErrors(page);
  });

  // ── AC-6 — THE gap. Bubble in <p> only; never in h2/h3; ⌘B/⌘K inert in headings.
  test("AC-6 — bubble appears in a paragraph but NOT in an h2/h3; ⌘B/⌘K no-op in headings", async ({
    page,
  }) => {
    await openBlocksMode(page, SLUG);
    const lines = await authorThreeKinds(page);
    const h2 = lines.nth(0);
    const h3 = lines.nth(1);
    const p = lines.nth(2);

    // Sanity: the three lines are the expected real elements.
    await expect(h2).toHaveJSProperty("tagName", "H2");
    await expect(h3).toHaveJSProperty("tagName", "H3");
    await expect(p).toHaveJSProperty("tagName", "P");

    // 1) Paragraph selection → the formatting bubble appears.
    //
    // THREE controls, not two: Italic joined Bold and Link on 2026-08-01 (refinement cycle
    // five). This assertion still said two, and because `workbench-admin-lists` was failing
    // first and blocking the whole project chain, no CI run ever reached it to say so — the
    // regression sat green-by-absence on develop. Counted rather than named so a fourth
    // control cannot slip in unnoticed either.
    await p.click();
    await selectActiveLine(page);
    await expect(bubble(page)).toBeVisible();
    await expect(bubble(page).getByRole("button")).toHaveCount(3);

    // 2) Headline (h2) selection → NO bubble at all.
    await h2.click();
    await selectActiveLine(page);
    await expect(bubble(page)).toHaveCount(0);
    // ⌘B in the headline is a no-op: no <strong> minted.
    await page.keyboard.press(`${MOD}+KeyB`);
    await expect(h2.locator("strong")).toHaveCount(0);
    // ⌘K in the headline is a no-op: no link field opens.
    await page.keyboard.press(`${MOD}+KeyK`);
    await expect(linkField(page)).toHaveCount(0);
    await expect(bubble(page)).toHaveCount(0);

    // 3) Subheading (h3) selection → NO bubble; ⌘B/⌘K inert.
    await h3.click();
    await selectActiveLine(page);
    await expect(bubble(page)).toHaveCount(0);
    await page.keyboard.press(`${MOD}+KeyB`);
    await expect(h3.locator("strong")).toHaveCount(0);
    await page.keyboard.press(`${MOD}+KeyK`);
    await expect(linkField(page)).toHaveCount(0);

    // 4) Back in the paragraph the bubble still works (no regression).
    await p.click();
    await selectActiveLine(page);
    await expect(bubble(page)).toBeVisible();

    expect(consoleErrors, consoleErrors.join("\n")).toEqual([]);
  });

  // ── AC-8 — paste rich/bold/linked content into a heading yields PLAIN TEXT only.
  test("AC-8 — pasting rich content into an h2/h3 strips marks + links to plain text", async ({
    page,
  }) => {
    await openBlocksMode(page, SLUG);
    await addSection(page);
    const lines = page.locator(".tlr-sec-line-text");

    const richPaste = (el: HTMLElement) => {
      const html =
        '<p><b>Bold</b> and <a href="https://evil.example/cite">linked</a> words</p>';
      const dt = new DataTransfer();
      dt.setData("text/html", html);
      dt.setData("text/plain", "Bold and linked words");
      el.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: dt,
          bubbles: true,
          cancelable: true,
        }),
      );
    };

    // Paste into the h2 headline.
    const h2 = lines.nth(0);
    await h2.click();
    await h2.evaluate(richPaste);
    await expect(h2).toContainText("Bold and linked words");
    await expect(h2.locator("strong")).toHaveCount(0);
    await expect(h2.locator(".tlr-sec-link")).toHaveCount(0);

    // Add an h3 subheading and paste into it too.
    await h2.click();
    await page
      .getByRole("button", { name: /\+\s*subheading/i })
      .first()
      .click();
    const h3 = page.locator("h3.tlr-sec-line-text").first();
    await h3.click();
    await h3.evaluate(richPaste);
    await expect(h3).toContainText("Bold and linked words");
    await expect(h3.locator("strong")).toHaveCount(0);
    await expect(h3.locator(".tlr-sec-link")).toHaveCount(0);

    expect(consoleErrors, consoleErrors.join("\n")).toEqual([]);
  });

  // ── AC-1/AC-2/AC-5 — publish round-trip; assert the PUBLIC SSR HTML.
  test("AC-1/AC-2/AC-5 — off-site link renders new-tab+rel, internal stays bare, heading is plain", async ({
    page,
  }) => {
    await openBlocksMode(page, RT_SLUG);
    await clearStack(page);

    // Author: h2 headline + two single-word paragraphs we link.
    await addSection(page);
    const lines = page.locator(".tlr-sec-line-text");
    await lines.nth(0).click();
    await page.keyboard.type("Citations");

    // Paragraph 1 → "Example" linked off-site (https://example.com).
    await page
      .getByRole("button", { name: /\+\s*paragraph/i })
      .first()
      .click();
    await page.locator("p.tlr-sec-line-text").nth(0).click();
    await page.keyboard.type("Example");
    await selectActiveLine(page);
    await page.getByRole("button", { name: /^link$/i }).click();
    await linkField(page).fill("https://example.com");
    await linkField(page).press("Enter");
    await expect(
      page.locator("p.tlr-sec-line-text").nth(0).locator(".tlr-sec-link"),
    ).toHaveAttribute("data-href", "https://example.com");

    // Paragraph 2 → "Internal" linked site-relative (/about).
    await page.locator("p.tlr-sec-line-text").nth(0).click();
    await page
      .getByRole("button", { name: /\+\s*paragraph/i })
      .first()
      .click();
    await page.locator("p.tlr-sec-line-text").nth(1).click();
    await page.keyboard.type("Internal");
    await selectActiveLine(page);
    await page.getByRole("button", { name: /^link$/i }).click();
    await linkField(page).fill("/about");
    await linkField(page).press("Enter");
    await expect(
      page.locator("p.tlr-sec-line-text").nth(1).locator(".tlr-sec-link"),
    ).toHaveAttribute("data-href", "/about");

    // Save-on-navigate to the Page tab fires the PUT (persists the body).
    const putDone = page.waitForResponse(
      (r) =>
        r.request().method() === "PUT" &&
        r.url().includes(`/workbench/${RT_SLUG}`),
    );
    await page.getByRole("link", { name: "Page", exact: true }).click();
    await putDone;

    // Ensure published — DETERMINISTICALLY, and fail loudly if we cannot.
    //
    // The previous version said "the seed already publishes the round-trip page, so the save
    // above is already live". That is FALSE on a cold scaffold, which is the only kind CI builds:
    // `our-story` is not seeded at all — `e2e/fixtures.setup.ts` CREATES it, and PageCreate
    // makes it a DRAFT. So publication here is not a belt-and-braces no-op; it is the
    // only thing that publishes the page, and the whole assertion below depends on it.
    //
    // It was also silent twice over: `count() > 0` skipped when the radio had not
    // rendered, and `.catch(() => {})` swallowed a failed click. Either way the page
    // stayed a draft, the public GET (published-only) never grew the anchor, and the poll
    // below burned its full 20s budget. That is exactly what CI showed on run
    // 30207777435 — this test took 23.2s (20s poll + its normal 3.2s) while its three
    // siblings took the SAME time as on the green run, so the runner was not slow: the
    // content genuinely never published.
    const publishRadio = page.getByRole("radio", { name: /^publish(ed)?$/i });
    await expect(
      publishRadio,
      "the Publish control must exist — the page cannot be published without it",
    ).toBeVisible();
    if (!(await publishRadio.isChecked())) {
      await publishRadio.click();
    }
    await expect(publishRadio, "the page must end up published").toBeChecked();
    await expect(publishRadio, "a published page names its state (BACKLOG-0170)").toHaveAccessibleName(/^published$/i);

    // ── Assert the PUBLIC page (SSR). Poll until the newly-published off-site anchor is
    // LIVE — not merely the "Citations" heading, which can appear (from the just-saved
    // heading or a prior publish) before the updated link propagates, racing the exact-
    // string assertion. Gating on the anchor itself makes the readback deterministic.
    let html = "";
    await expect
      .poll(
        async () => {
          const r = await page.request.get(`/${RT_SLUG}`);
          html = r.ok() ? await r.text() : "";
          return html.includes(
            'target="_blank" rel="noopener noreferrer">Example</a>',
          )
            ? "ready"
            : "pending";
        },
        { timeout: 20000 },
      )
      .toBe("ready");

    // AC-1: off-site https → new tab + security rel, NO nofollow/ugc (AC-9). The renderer
    // names every authored prose link `tlr-prose-link` (ADR-0100).
    expect(html).toContain(
      '<a class="tlr-prose-link" href="https://example.com" target="_blank" rel="noopener noreferrer">Example</a>',
    );
    expect(html).not.toMatch(/href="https:\/\/example\.com"[^>]*nofollow/);
    expect(html).not.toMatch(/href="https:\/\/example\.com"[^>]*ugc/);

    // AC-2: internal /about → bare anchor, NO target/rel.
    expect(html).toContain(
      '<a class="tlr-prose-link" href="/about">Internal</a>',
    );
    const internalTag =
      html.match(/<a class="tlr-prose-link" href="\/about"[^>]*>/)?.[0] ?? "";
    expect(internalTag).not.toContain("target");
    expect(internalTag).not.toContain("rel=");

    // AC-5: the heading renders plain — no <a>, no <strong> inside the <h2>. The public
    // heading carries an id for anchoring (e.g. <h2 id="citations">), so match <h2 …>
    // with its optional attributes — the "plain" assertion is about its CONTENT, not the
    // heading element itself carrying an id.
    const h2Block = html.match(/<h2[^>]*>[\s\S]*?<\/h2>/)?.[0] ?? "";
    expect(h2Block).toContain("Citations");
    expect(h2Block).not.toContain("<a ");
    expect(h2Block).not.toContain("<strong>");

    // Also confirm via the live DOM (the rendered anchor is a real link).
    await page.goto(`/${RT_SLUG}`);
    const offsite = page.locator('a[href="https://example.com"]');
    await expect(offsite).toHaveAttribute("target", "_blank");
    await expect(offsite).toHaveAttribute("rel", "noopener noreferrer");

    expect(consoleErrors, consoleErrors.join("\n")).toEqual([]);
  });

  // ── AC-3 — the link field refuses http:// (https-only) with an own-UI error and
  // does NOT commit; a safe href then commits (the same LinkField → safeHrefClient
  // path the vitest corpus proves, asserted live at the surface).
  test("AC-3 — link field refuses http:// own-UI; commits a safe https href", async ({
    page,
  }) => {
    await openBlocksMode(page, SLUG);
    await addSection(page);
    await page.locator(".tlr-sec-line-text").nth(0).click();
    await page.keyboard.type("Head");
    await page
      .getByRole("button", { name: /\+\s*paragraph/i })
      .first()
      .click();
    const p = page.locator("p.tlr-sec-line-text").first();
    await p.click();
    await page.keyboard.type("cite");
    await selectActiveLine(page);
    await page.getByRole("button", { name: /^link$/i }).click();
    // http:// is refused with the verbatim own-UI message; no link minted.
    await linkField(page).fill("http://insecure.example");
    await linkField(page).press("Enter");
    await expect(page.getByRole("alert")).toContainText(
      /https:\/\/ or a site-relative path/i,
    );
    await expect(p.locator(".tlr-sec-link")).toHaveCount(0);
    // A safe https href then commits.
    await linkField(page).fill("https://example.com");
    await linkField(page).press("Enter");
    await expect(p.locator(".tlr-sec-link")).toHaveAttribute(
      "data-href",
      "https://example.com",
    );
    expect(consoleErrors, consoleErrors.join("\n")).toEqual([]);
  });

  // RESTORED 2026-08-06 (BACKLOG-0018). The ticket named three surfaces; this is a
  // FOURTH that also lost its axe net in PR #118 and was not counted (see the PR body).
  //
  // It overlaps `section-editor.spec.ts`'s scan on the region — both scan
  // `.tlr-sec-editor` — and is kept anyway, because the RISK is different: here the
  // surface is carrying a Section with heading and paragraph lines authored into it,
  // with the bubble and link field open over real content rather than an empty line.
  // Contrast against text is only measurable where text exists.
  //
  // The deleted version also asserted Monaco mounts cleanly in Code mode. That half is
  // console-error coverage, not a11y — it belongs to BACKLOG-0015's bucket with the rest
  // of the behavioural assertions, and is deliberately not smuggled in here.
  test("a11y — the authored Section surface has no serious WCAG 2.1 AA violation", async ({
    page,
  }) => {
    await openBlocksMode(page, SLUG);
    await clearStack(page);
    await addSection(page);

    // Real content, so the contrast rules have something to measure.
    const lines = page.locator(".tlr-sec-line-text");
    await lines.nth(0).click();
    await page.keyboard.type("Heading");
    await page
      .getByRole("button", { name: /\+\s*paragraph/i })
      .first()
      .click();
    const p = page.locator("p.tlr-sec-line-text").first();
    await p.click();
    await page.keyboard.type("link me");

    // The two transient surfaces: the selection bubble and the link field.
    await selectActiveLine(page);
    await expect(bubble(page)).toBeVisible();
    await page.getByRole("button", { name: /^link$/i }).click();
    await expect(linkField(page)).toBeVisible();

    await expectNoSeriousA11yViolations(page, ".tlr-sec-editor");
  });
});
