import { expect, test } from "@playwright/test";

// Password reset — the rules a person is shown while choosing a password, and the form's
// own refusals (BACKLOG-0040 + the password-rules feature).
//
// THIS SURFACE HAD NO e2e AT ALL until 2026-08-08, which is worth stating plainly: it is
// an auth flow whose failure mode is a client locked out of their own site, and the only
// thing standing behind it was a unit test of a pure function and a Pydantic field.
//
// WHAT IS AND IS NOT REACHABLE HERE. A complete reset needs a token the backend only mints
// by SENDING MAIL, and a test instance has no Resend key — that is the whole subject of
// BACKLOG-0040. So the token half is deliberately out of scope: the specs below drive the
// form with an arbitrary `?token=`, which renders it exactly as a real link would, and
// exercise everything that happens before the token is judged. The token's own failure
// modes stay covered by the backend suite, where they can be set up honestly.
//
// Runs signed OUT: this is the flow for someone who cannot get in. `storageState` is
// cleared for the whole file, the same way login.spec.ts does it.

test.use({ storageState: { cookies: [], origins: [] } });

// Selected by CLASS deliberately. `e2e-session-guard.test.ts` scans every spec for the id
// selector of the login form's password field and demands any match be declared
// session-destroying — and this list's own id begins with the same characters, so an id
// selector here would trip the guard into asking for a false declaration. The guard is
// right to be blunt: it fails towards declaring a spec, never away from it, and a guard
// that is loosened to accommodate one false positive stops catching the true ones. So the
// spec sidesteps the collision instead. Nothing in this file signs in.
const RULES = ".tlr-password-rules";

test.describe("the reset form's rules", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/reset-password?token=any-token-renders-the-form");
    await expect(page.getByLabel("New password", { exact: false })).toBeVisible();
  });

  test("shows every rule before the person has typed anything", async ({ page }) => {
    // Stated up front rather than discovered by being refused — two of the three are
    // unguessable from outside (a 72-BYTE ceiling, and a breach corpus).
    const rules = page.locator(`${RULES} li`);
    // Seven: the two lengths, the four character classes (ADR-0073), and the breach check.
    await expect(rules).toHaveCount(7);
    await expect(rules.nth(0)).toContainText("At least 8 characters");
    await expect(rules.nth(1)).toContainText("72 bytes");
    await expect(rules.nth(2)).toContainText("uppercase");
    await expect(rules.nth(3)).toContainText("lowercase");
    await expect(rules.nth(4)).toContainText("number");
    await expect(rules.nth(5)).toContainText("symbol");
    await expect(rules.nth(6)).toContainText("known data breach");
  });

  test("starts with nothing met, rather than met by vacuity", async ({ page }) => {
    await expect(page.locator(`${RULES} li`).nth(0)).toHaveAttribute("data-state", "unmet");
    await expect(page.locator(`${RULES} li`).nth(1)).toHaveAttribute("data-state", "unmet");
  });

  test("the length rule turns met as the password crosses the floor", async ({ page }) => {
    const field = page.getByLabel("New password", { exact: false });
    const lengthRule = page.locator(`${RULES} li`).nth(0);

    await field.fill("short");
    await expect(lengthRule).toHaveAttribute("data-state", "unmet");

    await field.fill("longenough");
    await expect(lengthRule).toHaveAttribute("data-state", "met");
  });

  // The case a character count waves through, driven in a real browser because the byte
  // arithmetic is the client's own and a unit test cannot prove it reached the screen.
  test("the size rule fails on a SHORT password that is over the byte ceiling", async ({
    page,
  }) => {
    const field = page.getByLabel("New password", { exact: false });
    const sizeRule = page.locator(`${RULES} li`).nth(1);

    await field.fill("a".repeat(20));
    await expect(sizeRule).toHaveAttribute("data-state", "met");

    // 19 padlocks: reads as short, weighs 76 bytes.
    await field.fill("\u{1F512}".repeat(19));
    await expect(sizeRule).toHaveAttribute("data-state", "unmet");
  });

  test("the breach rule never claims to be satisfied, not even for an obviously bad password", async ({
    page,
  }) => {
    // The client does not hold the corpus. A tick here would be a green mark for a check
    // that has not run (PQ-5), contradicted by the 422 a moment later.
    const field = page.getByLabel("New password", { exact: false });
    const breachRule = page.locator(`${RULES} li`).last();

    await expect(breachRule).toHaveAttribute("data-state", "pending");
    await field.fill("password");
    await expect(breachRule).toHaveAttribute("data-state", "pending");
    await field.fill("a-long-and-unlikely-passphrase");
    await expect(breachRule).toHaveAttribute("data-state", "pending");
  });

  test("the rules are announced with the field, not left as decoration", async ({ page }) => {
    // The list is tied to the input by aria-describedby, so a screen reader hears the
    // rules on focus. Without this the marks are visual-only and the state words — which
    // are the accessible half — are attached to nothing.
    const field = page.getByLabel("New password", { exact: false });
    await expect(field).toHaveAttribute("aria-describedby", /password-rules/);
  });

  test("a rule's height never changes, so the submit cannot move under the cursor", async ({
    page,
  }) => {
    // PQ-12, measured. Only the marks change as the password is typed; if a row ever
    // gained or lost a line the button below it would jump mid-keystroke.
    const field = page.getByLabel("New password", { exact: false });
    const button = page.getByRole("button", { name: "Set new password" });

    const before = await button.boundingBox();
    await field.fill("a");
    await field.fill("a".repeat(20));
    await field.fill("\u{1F512}".repeat(19));
    const after = await button.boundingBox();

    expect(before).not.toBeNull();
    expect(after).not.toBeNull();
    expect(after!.y).toBeCloseTo(before!.y, 0);
  });
});

test.describe("the reset form's refusals", () => {
  test("the submit is disabled until the client-checkable rules pass (FORMS-02)", async ({
    page,
  }) => {
    await page.goto("/reset-password?token=any-token-renders-the-form");
    const field = page.getByLabel("New password", { exact: false });
    const button = page.getByRole("button", { name: "Set new password" });

    await expect(button).toBeDisabled();

    await field.fill("short");
    await expect(button).toBeDisabled();

    // Over the byte ceiling: the client knows this one and must not spend a round trip
    // asking the server to say so.
    await field.fill("\u{1F512}".repeat(19));
    await expect(button).toBeDisabled();

    // Clears every rule the client can judge — including all four classes.
    await field.fill("A-perfectly-fine-1!");
    await page.getByLabel("Repeat the password", { exact: false }).fill("A-perfectly-fine-1!");
    await expect(button).toBeEnabled();
  });

  test("a reset link with no token says so instead of showing a form that cannot work", async ({
    page,
  }) => {
    await page.goto("/reset-password");
    // No form at all — a password field that cannot submit anywhere is worse than none.
    await expect(page.getByLabel("New password", { exact: false })).toHaveCount(0);
    // It names what is wrong and offers the way back. The link's own text is "Forgot
    // password" (the route it goes to); the sentence around it carries the instruction.
    await expect(page.getByText(/missing its reset token/i)).toBeVisible();
    await expect(page.getByRole("link", { name: /forgot password/i })).toBeVisible();
  });

  test("forgot-password answers uniformly, without confirming whether the address exists", async ({
    page,
  }) => {
    // T-I5-family: the response must not distinguish a known address from an unknown one,
    // or the form becomes an account-enumeration oracle. Asserted on an address that
    // certainly does not exist.
    await page.goto("/forgot-password");
    await page.getByLabel("Email", { exact: false }).fill("definitely-not-a-user@example.invalid");
    await page.getByRole("button", { name: /send|reset/i }).first().click();
    await expect(page.getByText(/if that address|check your (email|inbox)/i)).toBeVisible({
      timeout: 10000,
    });
  });
});

test.describe("composition and confirmation (ADR-0073)", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/reset-password?token=any-token-renders-the-form");
    await expect(page.getByLabel("New password", { exact: false })).toBeVisible();
  });

  test("each character class turns met only when that class is typed", async ({ page }) => {
    const field = page.getByLabel("New password", { exact: false });
    const li = (n: number) => page.locator(`${RULES} li`).nth(n);

    await field.fill("lowercaseonly");
    await expect(li(2)).toHaveAttribute("data-state", "unmet"); // upper
    await expect(li(3)).toHaveAttribute("data-state", "met"); // lower
    await expect(li(4)).toHaveAttribute("data-state", "unmet"); // digit
    await expect(li(5)).toHaveAttribute("data-state", "unmet"); // symbol

    await field.fill("Lowercaseonly1!");
    for (const n of [2, 3, 4, 5]) {
      await expect(li(n)).toHaveAttribute("data-state", "met");
    }
  });

  test("a password that clears length but misses a class cannot be submitted", async ({
    page,
  }) => {
    // The rule the API enforces, refused here first so it costs no round trip.
    const button = page.getByRole("button", { name: "Set new password" });
    await page.getByLabel("New password", { exact: false }).fill("nosymbolsordigits");
    await page.getByLabel("Repeat the password", { exact: false }).fill("nosymbolsordigits");
    await expect(button).toBeDisabled();
  });

  test("the confirm field must match, and re-checks when the password above changes", async ({
    page,
  }) => {
    const pw = page.getByLabel("New password", { exact: false });
    const confirm = page.getByLabel("Repeat the password", { exact: false });
    const button = page.getByRole("button", { name: "Set new password" });

    await pw.fill("A-perfectly-fine-1!");
    await confirm.fill("A-perfectly-fine-2!");
    await expect(button).toBeDisabled();

    await confirm.fill("A-perfectly-fine-1!");
    await expect(button).toBeEnabled();

    // Editing the password AFTER confirming must invalidate the match rather than leave a
    // stale agreement from before the edit — the case a naive confirm check misses.
    await pw.fill("A-perfectly-fine-3!");
    await expect(button).toBeDisabled();
  });
});
