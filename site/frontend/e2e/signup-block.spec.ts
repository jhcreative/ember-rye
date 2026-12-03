import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// ECOM-FRESH-M1b — PP-14 instance e2e (Jen). The vitest suites cover the pure render/model rules
// and the backend suite covers the route's controls; THIS proves the parts that exist only in a
// real browser against the running stack:
//
//   1. The Signup choice is OFFERED at all — it is capability-gated on the installed module
//      registry, which is a build-time value no unit test can observe.
//   2. Authoring round-trips: the block persists, publishes, and renders the house composition
//      (centered h2, copy, field + button on ONE line).
//   3. The public submit works, and the confirmation is the HONEST one — "check your inbox",
//      never "subscribed". That message is produced by the enhancer at runtime.
//   4. It still works with JS OFF, which is the whole point of emitting a real <form>.
test.use({ video: "on" });

// This whole file describes a MODULE surface. The Signup block exists only where the `email`
// module is installed; the capability gate correctly drops it from the +Panel everywhere else.
// CI's scaffold-e2e builds a module-LESS brochure instance, so these four tests cannot pass
// there — and must not pretend to. They SKIP, visibly, with the reason attached.
//
// The probe is the public signup route itself: GET returns 405 (the route exists, wrong method)
// where the module is installed, and 404 where it is not. It needs no auth and has no side
// effects, so a dead admin session can never masquerade as "module absent" and quietly skip the
// suite — only a real 404 does that. Any other status falls through and the test runs, failing
// loudly if the instance is broken.
test.beforeEach(async ({ request }) => {
  const res = await request.get("/api/modules/email/signup");
  test.skip(
    res.status() === 404,
    "the `email` module is not installed on this instance — the Signup block does not exist here",
  );
});

// QA-04 — TWO pages, and they are this spec's own.
//
// `SLUG` is the AUTHORING page: the two editor tests below drive the real editor against it,
// and the first thing they do is clear its block stack. It used to be `our-story`, which
// `blocks08-offsite-links` also clears and rewrites — the suite passed only because `blocks08`
// happens to sort first, which is ordering luck rather than a property of anything.
//
// `PUBLIC_SLUG` is a SEPARATE page whose published signup block `fixtures.setup.ts` provisions
// through the API. The public-submit test at the bottom of this file used to read the page the
// authoring test had just published — so when authoring failed, or its publish had not
// propagated, the submit test waited twenty seconds for a form nobody had put there and
// reported it as a Signup-block defect. A comment claimed that dependency was "declared
// explicitly"; a comment is not a mechanism, and the test still could not tell "the block is
// broken" from "the block was never there" (PQ-7).
//
// Two pages and not one, deliberately: the authoring test MUTATES its page, and a shared page
// would re-create the coupling in a new form.
const SLUG = process.env.E2E_SIGNUP_SLUG ?? "e2e-signup-editor";
const PUBLIC_SLUG = process.env.E2E_SIGNUP_PUBLIC_SLUG ?? "e2e-signup-public";
const HEADING = "Join the Ember list";
const BODY = "One email a month.";
const SUBMIT = "Count me in";

async function openContent(page: Page, slug: string) {
  await page.goto(`/workbench/${slug}/content`);
  await page.evaluate(() => window.sessionStorage.clear());
  await page.goto(`/workbench/${slug}/content`);
}

// Empty the authoring page ON THE SERVER, not just on screen. The editor's hold-back reads what
// the page last SAVED (0340's savedBlockAtRisk): an untitled Signup on a page that never held one
// is "Not saved yet", while one that replaces a SAVED signup is "Changes not saved" and holds the
// whole save, so the deletion is never sent half-made. `clearStack` alone leaves that saved block
// on the server, and the notice then depends on which test ran before (v1.0.3 gate, 2026-10-04).
async function emptyOnServer(request: APIRequestContext, slug: string) {
  const res = await request.get(`/api/pages/${slug}?preview=1`);
  expect(res.ok(), `the authoring page '${slug}' must exist (fixtures.setup.ts)`).toBeTruthy();
  const page = await res.json();
  const put = await request.put(`/api/pages/${slug}`, {
    data: { title: page.title, html: "", js: page.js ?? "", scss: page.scss ?? "", content_mode: "blocks", blocks: [] },
  });
  expect(put.ok(), await put.text()).toBeTruthy();
  const back = await (await request.get(`/api/pages/${slug}?preview=1`)).json();
  expect(back.blocks, "the authoring page reads back empty").toEqual([]);
}

async function clearStack(page: Page) {
  for (let guard = 0; guard < 40; guard++) {
    const removers = page.getByRole("button", { name: /remove block/i });
    if ((await removers.count()) === 0) break;
    await removers.first().click();
  }
}

test("AC-M1b.05 — Signup is offered in the +Panel list (capability-gated)", async ({ page }) => {
  await openContent(page, SLUG);
  await page.getByRole("button", { name: /\+\s*panel/i }).first().click();
  // Present because the email module declares the `email-signup` capability. On a brochure
  // install this choice is DROPPED, which is the behaviour the gate exists for.
  await page.getByRole("tab", { name: "Audience" }).click(); // BACKLOG-0349
  await expect(page.getByRole("button", { name: /^signup/i })).toBeVisible();
  // Close the panel we opened. PQ-7: leaving it open let its overlay swallow the NEXT test's
  // clicks, which is exactly how this file failed in-file while passing in isolation.
  await page.keyboard.press("Escape");
});

test("AC-M1b.07/.09 — authoring round-trips and publishes the house composition", async ({
  page,
}) => {
  await openContent(page, SLUG);
  await clearStack(page);
  await page.getByRole("button", { name: /\+\s*panel/i }).first().click();
  await page.getByRole("tab", { name: "Audience" }).click(); // BACKLOG-0349
  await page.getByRole("button", { name: /^signup/i }).click();

  // The editor previews the PUBLISHED composition, so the fields ARE the on-site elements.
  // "Signup title" — the field's accessible name moved with the vocabulary rename
  // (ADR-0085: heading/body -> title/description). The editor is unchanged; this is
  // the spec following the words an author now sees.
  await page.getByLabel("Signup title").fill(HEADING);
  await page.getByLabel("Signup copy").fill(BODY);
  await page.getByLabel("Button label").fill(SUBMIT);

  // Save-on-navigate to the Page tab fires the PUT (the editor has no Publish button — it
  // autosaves, and publication is a radio on the Page tab; learned the hard way here).
  const putDone = page.waitForResponse(
    (r) => r.request().method() === "PUT" && r.url().includes(`/workbench/${SLUG}`),
  );
  await page.getByRole("link", { name: "Page", exact: true }).click();
  await putDone;

  // Publish DETERMINISTICALLY — a fixture page is created as a DRAFT, and the public GET is
  // published-only, so this is the only thing that makes the assertions below possible.
  //
  // The publish PUT is AWAITED, not just clicked. `toBeChecked()` only proves the radio's client
  // state changed; the public route reads the database. Navigating on the strength of the radio
  // alone raced the save and the next line got "Page not found" on a cold instance. This test
  // only ever passed before because it was pointed at a page that was ALREADY published, which
  // hid the race — and CI always runs cold.
  const publishRadio = page.getByRole("radio", { name: /^publish(ed)?$/i });
  await expect(
    publishRadio,
    "the Publish control must exist — the page cannot be published without it",
  ).toBeVisible();
  if (!(await publishRadio.isChecked())) {
    const publishDone = page.waitForResponse(
      (r) =>
        r.request().method() === "PUT" && r.url().includes(`/workbench/${SLUG}`) && r.ok(),
    );
    await publishRadio.click();
    await publishDone;
  }
  await expect(publishRadio, "the page must end up published").toBeChecked();
  await expect(publishRadio, "a published page names its state (BACKLOG-0170)").toHaveAccessibleName(/^published$/i);

  // The public page: centered h2, the copy, and the field + button on one line.
  await page.goto(`/${SLUG}`);
  // `tlr-cta-title` / `tlr-cta-body`, NOT `tlr-signup-*` (BACKLOG-0119). The signup block was
  // folded into the shared CTA panel frame: the section still carries `tlr-signup` (and
  // `data-tlr-signup`, which the enhancer keys on), but the heading and copy inside it are the
  // frame's. `app.scss` says so in the past tense — "signup used to keep its own
  // `.tlr-signup-title`" — and this spec never followed. It has been asserting markup that
  // stopped existing, so it could only ever fail, which is how it became two of develop's
  // standing reds. The composition it is here to prove is unchanged; only the class names are.
  await expect(page.locator("section.tlr-signup h2.tlr-cta-title")).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.locator("section.tlr-signup h2.tlr-cta-title")).toHaveText(HEADING);
  await expect(page.locator("section.tlr-signup p.tlr-cta-body")).toHaveText(BODY);
  await expect(page.locator("button.tlr-signup-submit")).toHaveText(SUBMIT);

  // One line: the input and the button share a row, so their vertical centres agree. Asserted
  // geometrically because "on the same line" is a layout claim, not a DOM-order claim.
  const field = await page.locator("input.tlr-signup-input").boundingBox();
  const button = await page.locator("button.tlr-signup-submit").boundingBox();
  expect(field && button).toBeTruthy();
  const fieldMid = field!.y + field!.height / 2;
  const buttonMid = button!.y + button!.height / 2;
  expect(Math.abs(fieldMid - buttonMid)).toBeLessThan(8);
  // …and the button is to the RIGHT of the field, not stacked under it.
  expect(button!.x).toBeGreaterThan(field!.x);
});

// QA-04 — depends on NOTHING in this file. It reads `PUBLIC_SLUG`, whose published signup
// block `fixtures.setup.ts` provisions through the API before any spec runs.
// BACKLOG-0098 — a picker-inserted Signup "returned 200 and was gone on reload". It was never a
// lost write: an untitled Signup is HELD BACK at the save boundary by design (PQ-21), and the
// placeholder "Join the list" made it look titled. The product now says so on the block. This
// pins both halves: the held-back block names why, and a titled one survives a hard reload.
test("BACKLOG-0098 — an untitled Signup says it is not saved; a titled one survives a reload", async ({
  page,
  request,
}) => {
  // Starts from a page that has never saved a Signup, in any order: AC-M1b.07 above saves a titled
  // one on this same page.
  await emptyOnServer(request, SLUG);
  await openContent(page, SLUG);
  await clearStack(page);
  await page.getByRole("button", { name: /\+\s*panel/i }).first().click();
  await page.getByRole("tab", { name: "Audience" }).click(); // BACKLOG-0349
  await page.getByRole("button", { name: /^signup/i }).click();

  const notice = page.getByText("Not saved yet — add a title.");
  await expect(notice, "an untitled Signup must say it is not saved").toBeVisible();

  await page.getByLabel("Signup title").fill(HEADING);
  await expect(notice, "a titled Signup is saveable — the notice goes").toHaveCount(0);

  const putDone = page.waitForResponse(
    (r) => r.request().method() === "PUT" && r.url().includes(`/workbench/${SLUG}`) && r.ok(),
  );
  await page.getByRole("link", { name: "Page", exact: true }).click();
  await putDone;

  await page.goto(`/workbench/${SLUG}/content`);
  await page.reload();
  await expect(
    page.getByLabel("Signup title"),
    "the titled Signup must survive a hard reload",
  ).toHaveValue(HEADING);
});

// The other half of the same rule (0340 review, PQ-21): replace a SAVED Signup with an untitled one
// and the save is held, not sent without it. The notice says so in its own words, nothing goes out,
// and the server still holds the titled Signup until the new one has a title.
test("BACKLOG-0098 / 0340 — an untitled Signup that replaces a saved one holds the save and says so", async ({
  page,
  request,
}) => {
  await emptyOnServer(request, SLUG);
  await openContent(page, SLUG);
  await page.getByRole("button", { name: /\+\s*panel/i }).first().click();
  await page.getByRole("tab", { name: "Audience" }).click(); // BACKLOG-0349
  await page.getByRole("button", { name: /^signup/i }).click();
  await page.getByLabel("Signup title").fill(HEADING);
  const saved = page.waitForResponse(
    (r) => r.request().method() === "PUT" && r.url().includes(`/workbench/${SLUG}`) && r.ok(),
  );
  await page.getByRole("link", { name: "Page", exact: true }).click();
  await saved;

  await openContent(page, SLUG);
  const puts: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "PUT" && r.url().includes(`/workbench/${SLUG}`)) puts.push(r.url());
  });
  await clearStack(page);
  await page.getByRole("button", { name: /\+\s*panel/i }).first().click();
  await page.getByRole("tab", { name: "Audience" }).click(); // BACKLOG-0349
  await page.getByRole("button", { name: /^signup/i }).click();
  await expect(page.getByText("Changes not saved — add a title.").first()).toBeVisible();
  await page.waitForTimeout(2500); // well past the 900 ms autosave debounce
  expect(puts, "no PUT may go out while the replacement is untitled").toEqual([]);
  const held = await (await request.get(`/api/pages/${SLUG}?preview=1`)).json();
  expect(held.blocks.map((b: { type: string; title?: string }) => [b.type, b.title])).toEqual([["signup", HEADING]]);
});

test("AC-M1b.08 — submitting confirms in place, and says 'check your inbox' (never 'subscribed')", async ({
  page,
}) => {
  test.setTimeout(60_000);
  // THE PRECONDITION, ASSERTED AS A PRECONDITION (QA-04 AC-4). Checked over the raw markup
  // before the browser is asked to wait on anything, so an unprovisioned page fails in under a
  // second saying what is actually wrong — instead of timing out for twenty seconds against
  // `form.tlr-signup-form`, which reads as "the Signup block is broken" and is the exact
  // misdirection this story exists to remove. A red result whose precondition was absent is no
  // more a result than a green one.
  const provisioned = await page.request.get(`/${PUBLIC_SLUG}`);
  expect(
    provisioned.ok() && (await provisioned.text()).includes("tlr-signup-form"),
    `the signup fixture page /${PUBLIC_SLUG} was never provisioned (status ${provisioned.status()}) ` +
      `— this is a FIXTURE failure, not a Signup block failure. See e2e/fixtures.setup.ts.`,
  ).toBeTruthy();

  await page.goto(`/${PUBLIC_SLUG}`);
  const form = page.locator("form.tlr-signup-form");
  await expect(form).toBeVisible();

  const input = page.locator("input.tlr-signup-input");
  const submit = page.locator("button.tlr-signup-submit");

  const status = page.locator("p.tlr-signup-status");

  // FILL, SUBMIT AND CONFIRM AS ONE RETRIED UNIT — because on a cold load any of the three
  // can be undone by the step after it.
  //
  // The body renders through `dangerouslySetInnerHTML`, and React RE-SYNCS that container on
  // hydration: the nodes are replaced beneath the stable wrapper. A value typed into the
  // pre-hydration input is discarded by that swap, the enhancer re-runs against a now-empty
  // field, and the submit button — which is gated on `input.checkValidity()` — goes back to
  // disabled and stays there, because no further `input` event is coming.
  //
  // Measured, not guessed. With only the FILL retried, the button reached enabled, the swap
  // landed, and the click then waited the full sixty seconds against
  // `<button disabled …>Count me in</button>`. So the retry has to span the whole interaction:
  // a swap at any point simply costs one more attempt with a fresh address.
  //
  // WORTH SAYING PLAINLY, because a retry can look like papering over a defect: a real visitor
  // who types in that window loses what they typed the same way. That is the Signup block's own
  // pre-hydration race, it predates this story, and QA-04 puts changes to the block explicitly
  // out of scope — so it is FILED (BACKLOG-0023), not fixed here. What this test still proves
  // without qualification is that a settled page submits and answers honestly.
  await expect(async () => {
    await input.fill(`e2e-${Date.now()}@example.test`);
    await expect(submit).toBeEnabled({ timeout: 1_000 });
    await submit.click({ timeout: 2_000 });
    // The status node is rendered before its text arrives, so this waits for the MESSAGE.
    await expect(status).toHaveText(/\S/, { timeout: 5_000 });
  }).toPass({ timeout: 45_000 });

  // Every assertion below is a RETRYING matcher, for the same reason the block above is
  // retried: nothing on this page is settled until React has finished with the container.

  // WHICH ending this instance owes depends on whether it can reach an ESP, and asserting
  // only one of them made this test wrong on a COLD scaffold — the only kind CI builds.
  // A site with the email module but no provider/list has nothing to send a confirmation
  // to, and says so rather than pretending (the same rule checkout applies, for the same
  // reason). `page.request` and not the bare `request` fixture: this probe needs the shared
  // admin session, and only the page's context carries it.
  const cfgRes = await page.request.get("/api/modules/email/config");
  const cfg = cfgRes.ok()
    ? ((await cfgRes.json()) as {
        provider: string | null;
        default_list_ref: string | null;
      })
    : null;
  const canSend = !!cfg?.provider && !!cfg?.default_list_ref;

  if (canSend) {
    // The honest message (ADR-0056 §9): the subscriber is NOT subscribed until they confirm.
    await expect(status).toContainText(/confirm/i);
    // Accepted — and the form STAYS, cleared and gated (John, 2026-07-31; BACKLOG-0139
    // settled the spec/enhancer disagreement in the ruling's favour): hiding it outright
    // removes the context the confirmation is about, while leaving the address in the field
    // would invite a second submit of the same value. So: visible, empty, and the submit
    // DISABLED — not submittable, without disappearing. This spec used to claim "REPLACED"
    // and no cold instance could reach the branch to say otherwise.
    await expect(form).toBeVisible();
    await expect(page.locator("input.tlr-signup-input")).toHaveValue("");
    await expect(form.locator("button[type=submit]")).toBeDisabled();
  } else {
    // The refusal is the feature — and it is the only ending a cold scaffold can reach.
    await expect(status).toContainText(/set up/i);
    // And the form STAYS, deliberately (signup-enhance.ts: a failure calls syncSubmitState
    // rather than hiding). Nothing was accepted, so hiding the only affordance would strand
    // a visitor who could otherwise retry the moment the owner configures a list. Asserted
    // rather than merely not-asserted, because "the form survives a refusal" is a real
    // product property and the natural regression is to hide it on every outcome.
    await expect(form).toBeVisible();
  }
  // Neither ending may ever claim a subscription happened.
  await expect(status).not.toContainText(/subscribed/i);
});

test("the block works with JavaScript OFF — a real form, not a JS widget", async ({ browser }) => {
  // The reason the renderer emits a real <form action=...>: a signup that only works with JS
  // silently loses subscribers on a slow phone (BP-3).
  //
  // QA-04 — reads the PROVISIONED page, not the one the authoring test happens to have
  // published. This test carried the same undeclared dependency as the submit test above it,
  // and would have failed the same misleading way for the same non-reason.
  const ctx = await browser.newContext({ javaScriptEnabled: false });
  const page = await ctx.newPage();
  const provisioned = await page.request.get(`/${PUBLIC_SLUG}`);
  expect(
    provisioned.ok() && (await provisioned.text()).includes("tlr-signup-form"),
    `the signup fixture page /${PUBLIC_SLUG} was never provisioned (status ${provisioned.status()}) ` +
      `— this is a FIXTURE failure, not a Signup block failure. See e2e/fixtures.setup.ts.`,
  ).toBeTruthy();
  await page.goto(`/${PUBLIC_SLUG}`);
  const form = page.locator("form.tlr-signup-form");
  await expect(form).toHaveAttribute("method", /post/i);
  await expect(form).toHaveAttribute("action", /\/api\/modules\/email\/signup/);
  await expect(page.locator("input.tlr-signup-input")).toBeVisible();
  await ctx.close();
});
