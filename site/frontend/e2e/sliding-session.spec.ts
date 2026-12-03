import { expect, request, test, type BrowserContext, type Page } from "@playwright/test";

// Sliding-session e2e (ADR-0018). Rather than wait out a 15-minute token, we
// override the READABLE companion cookie (tailor_session_expires) to simulate
// the clock — which is exactly what that cookie is for. The machine reads it and
// renews on activity / logs out when it lapses.
const EMAIL = process.env.E2E_ADMIN_EMAIL ?? "create@johnhiemstra.com";
const PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? "Password1234!";

// Signed OUT by design — this spec drives session expiry and renewal deliberately, so it
// owns its session rather than inheriting the suite-wide one (e2e/auth.setup.ts). Sharing
// the persisted admin state would make the token-expiry window untestable.
test.use({ storageState: { cookies: [], origins: [] } });


async function login(page: Page): Promise<void> {
  await page.goto("/login");
  await page.fill("#email", EMAIL);
  await page.fill("#password", PASSWORD);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).toHaveURL(/\/workbench/);
}

async function companion(context: BrowserContext) {
  return (await context.cookies()).find((c) => c.name === "tailor_session_expires");
}

async function overrideExpiry(context: BrowserContext, msFromNow: number): Promise<void> {
  const existing = await companion(context);
  if (!existing) throw new Error("no companion cookie present to override");
  await context.addCookies([
    {
      name: existing.name,
      value: String(Date.now() + msFromNow),
      domain: existing.domain,
      path: existing.path,
      secure: existing.secure,
      sameSite: existing.sameSite,
    },
  ]);
}

test("renews on activity when the token is near expiry", async ({ page, context }) => {
  await login(page);
  // Pretend the token is ~2 min from expiry — inside the 3-min renewal window.
  await overrideExpiry(context, 2 * 60_000);
  const before = Number((await companion(context))!.value);

  // KEEP MOVING WHILE POLLING — this is the fix for BACKLOG-0027's most repeated flake, and
  // the reason is a five-second throttle rather than a slow server.
  //
  // `SessionTimeout.onActivity` coalesces activity events on `ACTIVITY_THROTTLE_MS` (5s), and
  // it is the ONLY path to a renewal here: `tick` warns at `WARN_BEFORE_MS` (60s) and this test
  // simulates 2 minutes, so the interval never touches it. The old version fired two moves
  // back to back and then waited passively for 10s. `login()` ends with a click and a
  // navigation, and `SessionTimeout` mounts on the workbench — so if any pointermove or scroll
  // landed in the 5s before those two moves, BOTH were swallowed, and nothing generated another
  // event for the rest of the poll. The test could not recover: it was not slow, it was over.
  //
  // The measured failure says exactly that. `Received` was `1786114781692` and `before` was the
  // same number — the cookie still held the value the test itself wrote, so no renew was ever
  // attempted. Not a partial renewal, not a 429; nothing was sent.
  //
  // Re-issuing the move on every poll means that whenever the throttle clears, the next event
  // lands inside the window. Coordinates alternate because a pointermove to the position the
  // pointer already occupies does not fire.
  let x = 150;
  await expect
    .poll(
      async () => {
        x = x === 150 ? 300 : 150;
        await page.mouse.move(x, x);
        return Number((await companion(context))?.value ?? 0);
      },
      // Comfortably past one throttle period, so a move always lands. Longer than the old
      // 10s because the budget now has to cover the throttle, not just the round trip.
      { timeout: 20_000, intervals: [500, 1_000, 1_000, 2_000] },
    )
    // Renew issues a fresh ~15-min token, so the new expiry jumps well past the
    // simulated 2-min one.
    .toBeGreaterThan(before + 60_000);
});

test("logs out and redirects to /login when the session lapses while idle", async ({
  page,
  context,
}) => {
  await login(page);
  // Force the companion cookie to already-expired; the idle tick (≤10s) logs out.
  await overrideExpiry(context, -1_000);
  await expect(page).toHaveURL(/\/login/, { timeout: 20_000 });
});

// ── BACKLOG-0193: a session revoked SERVER-SIDE while the companion cookie still says
// alive. The cookie is the cheap fast path, not the authority: a backend restart, a revoke
// or a secret rotation kills the session and the cookie does not know. Before 0193 the
// editor stayed live with a "session has expired" toast on every autosave; now the seam logs
// out on the first 401 and the words come back after re-auth. ─────────────────────────

/** Delete this session's server row through a SEPARATE request context carrying the same
 *  cookie, so the browser context keeps its (now lying) cookies. `POST /api/auth/logout`
 *  deletes the row by jti — real server-side invalidation (routers/auth.py). */
async function revokeServerSide(context: BrowserContext, baseURL: string | undefined): Promise<void> {
  const cookies = await context.cookies();
  const api = await request.newContext({ baseURL, storageState: { cookies, origins: [] } });
  try {
    const res = await api.post("/api/auth/logout");
    expect(res.status()).toBe(204);
  } finally {
    await api.dispose();
  }
  // The browser still holds both cookies — the lie this spec exists to catch.
  expect(await companion(context)).toBeTruthy();
}

test("revoked server-side: coming back to the tab verifies with the server and logs out", async ({
  page,
  context,
  baseURL,
}) => {
  await login(page);
  await revokeServerSide(context, baseURL);
  // The tab comes back into view — `SessionTimeout` asks `/api/auth/me` rather than
  // trusting the cookie. Synthetic: Playwright cannot hide a tab, but the event is the
  // seam's contract, not the browser's.
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page).toHaveURL(/\/login\?next=/, { timeout: 20_000 });
});

test("revoked server-side: typing into a module editor logs out on the first 401 and the words survive re-auth", async ({
  page,
  context,
  baseURL,
}) => {
  const probe = await page.request.get("/api/modules/ecom/checkout");
  test.skip(probe.status() === 404, "ecom module not installed on this instance");

  await login(page);
  // A sellable to edit — the Sellable tab's pitch autosaves through the module's client
  // api (the exact surface John hit on rsb-987).
  const slug = "e2e-dead-session";
  let id: string;
  const found = await page.request.get(`/api/pages/shop/${slug}?preview=1`);
  if (found.ok()) {
    id = (await found.json()).id as string;
  } else {
    const created = await page.request.post("/api/pages", {
      data: { slug, title: "E2E Dead Session", parent_slug: "shop", under_module_pillar: true, nav_area: "private", html: "", js: "", scss: "" },
    });
    expect(created.status(), await created.text()).toBe(201);
    id = (await created.json()).id as string;
  }
  const ext = await page.request.put(`/api/modules/ecom/sellables/${id}`, {
    data: { sellable_kind: "physical_good", price_cents: 1200, currency: "USD", inventory_units: 3 },
  });
  expect(ext.status(), await ext.text()).toBe(200);
  const cleared = await page.request.put(`/api/modules/ecom/sellables/${id}/fold`, { data: { pitch: [], gallery_name: null } });
  expect(cleared.status()).toBe(200);

  await page.goto(`/workbench/${slug}`);
  const editor = page.locator('.tlr-sec-editor-shell[data-variant="prose"]');
  await expect(editor).toBeVisible();

  await revokeServerSide(context, baseURL);

  const words = `Typed after the session died ${Date.now().toString(36)}`;
  await editor.locator(".tlr-sec-line-text").first().click();
  await page.keyboard.type(words);
  // The autosave's 401 is the logout — no "Sign in again" toast, the page is gone.
  await expect(page).toHaveURL(/\/login\?next=/, { timeout: 20_000 });
  await expect(page.getByRole("region", { name: "Notifications" })).not.toContainText(/sign in again/i);

  // Back in: the draft the form kept lands in the pitch and autosaves.
  await page.fill("#email", EMAIL);
  await page.fill("#password", PASSWORD);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).toHaveURL(new RegExp(`/workbench/${slug}`));
  await expect(page.locator('.tlr-sec-editor-shell[data-variant="prose"]')).toContainText(words, { timeout: 15_000 });
  await expect(page.getByRole("region", { name: "Notifications" })).toContainText("Saved", { timeout: 15_000 });
});
