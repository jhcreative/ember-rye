import {
  expect,
  test,
  type APIRequestContext,
  type Page,
  type Browser,
} from "@playwright/test";
import { expectOk } from "./expect-response";

// ECOM-FRESH M2g/M3a/M3b + CONSENT-01 — the instance e2e for the only path that takes money
// (Jen, 2026-07-31). Until this file, cart and checkout were proven by unit tests plus a
// browser pass a human drove: nothing in CI protected them, so a regression in the buy path
// would have shipped green.
//
// What lives HERE rather than in a unit test — the strategy doc's §5, restated where it runs:
//
//   1. The buy controls survive a COLD load and a client-side navigation. That is the M1b
//      enhancer defect class, and it is invisible on a warm dev server.
//   2. A variant sellable starts DISABLED, enables on a choice, reprices to the chosen
//      combination, and refuses a sold-out one — four things that only exist once the page,
//      the enhancer and the server agree.
//   3. The consent bar appears IN CONTEXT and answering it does not dismiss the checkout.
//      That defect was found in a browser on 2026-07-31 and no unit test has its shape.
//   4. The confirmation is the HONEST one: recorded, held, and explicitly not charged.
//
// Deliberately NOT here: payment (M4 does not exist), concurrency (Postgres owns it — see
// docs/testing/2026-07-31-m3-commerce-test-strategy.md §3), and the full 2×2 variant matrix
// (the mechanism is the same and cheaper to prove in vitest).
test.use({ video: "on" });

// This whole file describes a MODULE surface. CI's scaffold-e2e builds a module-LESS brochure
// instance where /shop does not exist, so these tests cannot pass there — and must not pretend
// to. The probe is the public checkout route: GET returns 405 (the route exists, wrong method)
// where `ecom` is installed and 404 where it is not. No auth and no side effects, so a dead
// admin session can never masquerade as "module absent" and quietly skip the suite.
test.beforeEach(async ({ request }) => {
  const res = await request.get("/api/modules/ecom/checkout");
  test.skip(
    res.status() === 404,
    "the `ecom` module is not installed on this instance — there is no shop here",
  );
});

const SHIRT_SLUG = "e2e-variant-tee";
const SERVICE_SLUG = "e2e-service-consult";
const PRICE_BASE = 2800;
const PRICE_LARGE = 3200;

/**
 * Why provisioning goes through `page.request` rather than the standalone `request` fixture.
 *
 * The suite authenticates ONCE (auth.setup.ts) and hands every spec the cookies via
 * `storageState`, because the backend's `login_limiter` allows 5 logins per 60 seconds and a
 * login per test once burned an entire CI run on 429s. The standalone `request` fixture does
 * not send that session here — the cookie is `Secure`, and chromium's `http://localhost`
 * exemption applies to page navigation, not to a bare APIRequestContext.
 *
 * `page.request` shares the browser context's cookie jar, so it is already signed in. No
 * second login, no weakened cookie, no limiter pressure.
 */
/**
 * Provision one sellable with a size matrix, through the API.
 *
 * NOT from seed data: a cold scaffold has no showcase catalogue, and CI only ever builds cold
 * ones. Hermetic by construction (PQ-7) — the spec creates what it needs and asserts against
 * exactly that.
 */

/**
 * A SERVICE sellable — the bare substrate: a price and nothing else. No inventory, no
 * shipping, no variants (ADR-0058: `service` IS the substrate; the other facets add to it).
 *
 * It exists so "a services-only cart is never asked for an address" can actually RUN. That
 * test used to skip itself unless the showcase happened to have seeded `event-planning`,
 * and CI only ever builds cold instances — so on every run that mattered, the assertion
 * that shipping is asked ONLY for physical goods (John's M3 ruling) was never made.
 * Provisioning it here keeps the spec hermetic (PQ-7), the same way the shirt is.
 */
async function provisionService(request: APIRequestContext): Promise<string> {
  const found = await request.get(`/api/pages/shop/${SERVICE_SLUG}?preview=1`);
  let pageId: string | undefined = found.ok()
    ? ((await found.json()).id as string)
    : undefined;

  if (!pageId) {
    const created = await request.post("/api/pages", {
      data: {
        slug: SERVICE_SLUG,
        title: "E2E Consultation",
        html: "",
        js: "",
        scss: "",
        nav_area: "private",
        parent_slug: "shop",
        under_module_pillar: true,
      },
    });
    await expectOk(created, "could not create the checkout fixture page");
    pageId = (await created.json()).id as string;
  }

  const ext = await request.put(`/api/modules/ecom/sellables/${pageId}`, {
    data: {
      sellable_kind: "service",
      brand: null,
      price_cents: 50000,
      currency: "USD",
      // Required on the service facet (ADR-0058 §4: the bare substrate PLUS an
      // availability flag). "offered" is the sellable state; a service has no capacity —
      // bookable-with-capacity is an `event`, which is a different facet.
      bookable: "offered",
    },
  });
  await expectOk(ext, "could not write the sellable extension");

  // Shipping is per ORDER since ecom08 (ADR-0091 §2): one open-ended $6.00 band, so the
  // server's total below is $32.00 + $6.00 regardless of which instance runs this. A cold
  // instance has no tiers at all and would refuse the physical good outright.
  const tiers = await request.put("/api/modules/ecom/shipping", {
    data: { tiers: [{ min_items: 1, max_items: null, cents: 600 }] },
  });
  await expectOk(tiers, "could not write the shipping tiers");

  const published = await request.put(`/api/pages/shop/${SERVICE_SLUG}`, {
    data: {
      title: "E2E Consultation",
      html: "",
      js: "",
      scss: "",
      status: "published",
    },
  });
  await expectOk(published, "could not publish the checkout fixture page");
  return pageId;
}
async function provisionShirt(request: APIRequestContext): Promise<string> {
  // Resolve-or-create, in that order. `/api/pages` lists what a caller may SEE, and this
  // fixture page is a private DRAFT child until the publish below — so the list is the wrong
  // place to look for it. The child read with `?preview=1` is the one that answers honestly,
  // and it is what makes a re-run idempotent instead of colliding on the slug (PQ-7).
  const found = await request.get(`/api/pages/shop/${SHIRT_SLUG}?preview=1`);
  let pageId: string | undefined = found.ok()
    ? ((await found.json()).id as string)
    : undefined;

  if (!pageId) {
    const created = await request.post("/api/pages", {
      data: {
        slug: SHIRT_SLUG,
        title: "E2E Variant Tee",
        html: "",
        js: "",
        scss: "",
        nav_area: "private",
        parent_slug: "shop",
        under_module_pillar: true,
      },
    });
    await expectOk(created, "could not create the checkout fixture page");
    pageId = (await created.json()).id as string;
  }

  const ext = await request.put(`/api/modules/ecom/sellables/${pageId}`, {
    data: {
      sellable_kind: "physical_good",
      brand: null,
      price_cents: PRICE_BASE,
      currency: "USD",
      inventory_units: 50,
    },
  });
  await expectOk(ext, "could not write the sellable extension");

  // Small is GONE and Large costs more — the two states this file needs on one page.
  const variants = await request.put(
    `/api/modules/ecom/sellables/${pageId}/variants`,
    {
      data: {
        variants: [
          { option_1_key: "Size", option_1_value: "Small", count_available: 0 },
          {
            option_1_key: "Size",
            option_1_value: "Large",
            count_available: 6,
            price_cents: PRICE_LARGE,
          },
        ],
      },
    },
  );
  await expectOk(variants, "could not write the sellable variants");

  // PUBLISH IT, through the CHILD route. A sellable is a child of /shop, and
  // `PUT /api/pages/{slug}` resolves top-level pages only — it 404s on a child, which reads
  // exactly like "the page does not exist" and sent this fixture down a wrong path once.
  // The buffers are required by the update contract even when unchanged.
  const published = await request.put(`/api/pages/shop/${SHIRT_SLUG}`, {
    data: {
      title: "E2E Variant Tee",
      html: "",
      js: "",
      scss: "",
      status: "published",
    },
  });
  // A published page is a DRAFT until this lands — awaiting only the content write is how a
  // spec comes to 404 on a cold instance while passing against a warm one.
  await expectOk(published, "could not publish the checkout fixture page");

  return pageId as string;
}

async function openShirt(page: Page) {
  await page.goto(`/shop/${SHIRT_SLUG}`);
  await page.evaluate(() => window.localStorage.clear());
  await page.reload();
  // The controls are emitted `hidden` and revealed by the enhancer — a cart cannot work
  // without JavaScript, and a dead button is worse than no button.
  await expect(page.locator("[data-tlr-line]")).toBeVisible();
}

test.describe("the buying surface", () => {
  test.beforeEach(async ({ page }) => {
    await provisionShirt(page.request);
  });

  test("the buy controls appear on a cold load and after a navigation", async ({
    page,
  }) => {
    // Scoped to the sellable PAGE's buy wrapper: since M10's card refinement the storefront
    // index carries an Add-to-cart control on every card too, so a bare `[data-tlr-cart-add]`
    // resolves to one control per product while the click-through is still on /shop.
    const pageAdd = page.locator(".tlr-sellable__buy [data-tlr-cart-add]");
    await openShirt(page);
    await expect(pageAdd).toBeVisible();

    // The swap case: React re-syncs the container on a client-side navigation, and an
    // enhancer that bound to the replaced nodes silently stops working (the M1b defect).
    await page.goto("/shop");
    await page.getByRole("link", { name: "E2E Variant Tee" }).first().click();
    await expect(pageAdd).toBeVisible();
  });

  test("a variant sellable preselects the author's first AVAILABLE value and prices it — a sold-out first value is skipped", async ({
    page,
  }) => {
    await openShirt(page);
    const add = page.locator("[data-tlr-cart-add]");

    // John's ruling (2026-09-17, "silver preselected", PR #216) superseded M2g's "pre-selects
    // nothing": the row is live on load and the buyer changes a default rather than answering
    // a question. Small is the author's first value but it is GONE, so the first AVAILABLE
    // value — Large — is selected, the control is live, and the rail shows THAT combination's
    // price, not the sellable's base. (This assertion read the old rule until the cold Tier 3
    // of 2026-09-18 caught it: #216 merged on unit tests alone.)
    await expect(page.locator("[data-tlr-variant]")).toHaveValue("Large");
    await expect(add).toBeEnabled();
    await expect(page.locator(".tlr-sellable__price")).toHaveText("$32.00");
  });

  test("a sold-out option is disabled and says why", async ({ page }) => {
    await openShirt(page);
    const small = page.locator('[data-tlr-variant] option[value="Small"]');
    // `toBeDisabled()` does not consider an <option> disableable, so this asserts the DOM
    // property the browser actually honours.
    await expect(small).toHaveJSProperty("disabled", true);
    // The reason is in the LABEL, not only in styling — a cue only some buyers get is not a cue.
    await expect(small).toHaveText(/unavailable/i);
  });

  test("the cart survives a reload and is per-browser", async ({ page }) => {
    await openShirt(page);
    await page.locator("[data-tlr-variant]").selectOption("Large");
    await page.locator("[data-tlr-cart-add]").click();
    await expect(page.locator("#tlr-cart-drawer")).toBeVisible();
    await expect(page.locator(".tlr-cart-line__variant")).toHaveText(
      "Size: Large",
    );

    await page.reload();
    await expect(page.locator("#tlr-cart-button")).toHaveText("1");
    // BACKLOG-0200 — it is the LAST item of the HEADER nav, at every width: a buyer should not
    // have to scroll the page to reach the cart they just filled. (It was the footer's.)
    await expect(
      page.locator(".tlr-primary-nav > .tlr-cart-item > #tlr-cart-button"),
    ).toBeVisible();
    await expect(page.locator(".tlr-footer-nav #tlr-cart-button")).toHaveCount(
      0,
    );
  });
});

test.describe("checkout", () => {
  test.beforeEach(async ({ page }) => {
    await provisionShirt(page.request);
  });

  test("records an order, and says plainly that nothing was charged", async ({
    page,
  }) => {
    await openShirt(page);
    await page.locator("[data-tlr-variant]").selectOption("Large");
    await page.locator("[data-tlr-cart-add]").click();
    await page.locator("[data-tlr-checkout-start]").click();

    // The consent bar is raised BY the checkout — asked in context, not thrown at every
    // visitor — and answering it must not dismiss the form underneath. That defect cost a
    // typed email once and has no unit-test shape.
    const consent = page.locator("[data-tlr-consent]");
    await expect(consent).toBeVisible();
    await consent.getByRole("button", { name: /no thanks/i }).click();
    await expect(consent).toBeHidden();
    await expect(page.locator("[data-tlr-checkout-email]")).toBeVisible();

    const next = page.locator("[data-tlr-checkout-next]");
    await expect(next).toBeDisabled();
    await page
      .locator("[data-tlr-checkout-email]")
      .fill("e2e-buyer@example.test");
    await expect(next).toBeEnabled();
    await next.click();

    // A physical good is in the cart, so the address step exists — and only then.
    await expect(
      page.locator('[data-tlr-checkout-field="line1"]'),
    ).toBeVisible();
    await page.locator('[data-tlr-checkout-field="name"]').fill("E2E Buyer");
    await page
      .locator('[data-tlr-checkout-field="line1"]')
      .fill("84 Bellows Street");
    await page.locator('[data-tlr-checkout-field="city"]').fill("Northampton");
    await page.locator('[data-tlr-checkout-field="postal_code"]').fill("01060");
    await page.locator('[data-tlr-checkout-field="country"]').fill("US");
    await page.locator("[data-tlr-checkout-next]").click();

    await expect(page.locator(".tlr-cart-drawer__subtotal")).toHaveText(
      "$32.00",
    );
    await page.locator("[data-tlr-checkout-next]").click();

    // ── From here the ending DEPENDS ON HOW THE INSTANCE IS CONFIGURED ──────────────────
    //
    // This assertion originally recognised only one ending, and that was wrong in two
    // separate ways — both found on 2026-08-01, the first time the spec was ever run.
    // A shop has to be set up to sell, and it can be set up to two different depths:
    //
    //   1. NO EMAIL LIST → checkout refuses at review with EMAIL_LIST_NOT_CONFIGURED and
    //      no order is recorded. Deliberate (router.py:629): "a shop that cannot record
    //      its customer is not configured to sell yet", and discovering that after taking
    //      money is worse than a clear refusal before. THIS IS THE COLD-SCAFFOLD CASE, and
    //      therefore the only one CI can ever reach — a cold instance has no ESP credential.
    //   2. EMAIL LIST, NO PROCESSOR → the order IS recorded; `startPayment()` gets a 503
    //      and the step falls to `done` with the recorded-but-unpaid wording. The buyer is NOT
    //      on the customer list yet: the ESP capture waits for payment (BACKLOG-0337).
    //   3. EMAIL LIST + PROCESSOR → the order is recorded and the drawer STAYS on `payment`
    //      mounting the provider's form, so `.tlr-checkout__done` correctly never appears.
    //
    // Only the FIRST gate is probed, and deliberately so. Whether the shop can record a
    // customer is one unambiguous fact, and it decides whether an order exists at all.
    //
    // Whether the shop takes CARDS is not probed, because there is more than one answer:
    // `GET /payments/config` is M5's gate and additionally requires the public client key
    // the Accept UI mount needs, while M4's hosted flow needs only the charging pair — so a
    // box provisioned for M4 legitimately reaches the payment step while `/payments/config`
    // 503s (observed on `pay4`, 2026-08-01). Re-stating either rule here would put a second,
    // drifting copy of the configuration logic in the test — which is precisely the mistake
    // that made this assertion wrong in the first place.
    //
    // So for a shop that CAN record a customer, wait for whichever honest ending arrives and
    // hold that ending to its own contract. Both are correct; asserting only one is not.
    const emailConfig = await page.request.get("/api/modules/email/config");
    const email = emailConfig.ok()
      ? ((await emailConfig.json()) as {
          provider: string | null;
          default_list_ref: string | null;
        })
      : null;
    const canRecordCustomer = !!email?.provider && !!email?.default_list_ref;

    if (!canRecordCustomer) {
      // World 1. The refusal is the FEATURE, so assert it as one: the buyer is told, in
      // plain words, that nothing was charged — and is left on review with their cart
      // intact rather than dropped on a dead end.
      await expect(page.locator(".tlr-checkout__error")).toContainText(
        /not finished setting up.*nothing was charged/i,
        { timeout: 15_000 },
      );
      await expect(page.locator(".tlr-checkout__done")).toHaveCount(0);
      await expect(page.locator(".tlr-cart-drawer__subtotal")).toHaveText(
        "$32.00",
      );
      return;
    }

    // The order is recorded. Worlds 2 and 3 differ only in where the buyer is left.
    const done = page.locator(".tlr-checkout__done");
    const payingNote = page.locator(".tlr-checkout__note", {
      hasText: /never sees them|secure payment form/i,
    });
    await expect(done.or(payingNote).first()).toBeVisible({ timeout: 15_000 });

    if (await done.isVisible()) {
      // World 2 — no processor. The SERVER's total: $32.00 for the Large plus the $6.00
      // per-order band provisioned above.
      await expect(done).toContainText("$38.00");
      // The honest part. "Order confirmed" here would be the expensive kind of fake status —
      // the buyer would stop expecting to pay.
      await expect(done).toContainText(/nothing has been charged/i);
    } else {
      // World 3 — the buyer is being asked to pay. The note is the honest half: the card
      // fields are the processor's, and we say so before they type. `done` must NOT be on
      // screen, or the drawer would be claiming an ending it has not reached.
      await expect(done).toHaveCount(0);
    }
  });

  test("a services-only cart is never asked for an address", async ({
    page,
    request,
  }) => {
    // Provision our OWN service sellable rather than hoping the showcase seeded one. This
    // test used to `test.skip` unless `event-planning` happened to exist — and CI only ever
    // builds cold instances, so the assertion below (shipping is asked ONLY for physical
    // goods, John's M3 ruling) was never actually made on any run that gated a merge.
    await provisionService(request);

    await page.goto(`/shop/${SERVICE_SLUG}`);
    await page.evaluate(() => window.localStorage.clear());
    await page.reload();
    await page.locator("[data-tlr-cart-buy]").click();
    await page
      .locator("[data-tlr-checkout-email]")
      .fill("e2e-buyer@example.test");
    await page.locator("[data-tlr-checkout-next]").click();

    // Straight to review: a service is never shipped, so the field does not exist at all.
    await expect(page.locator('[data-tlr-checkout-field="line1"]')).toHaveCount(
      0,
    );
    await expect(page.locator(".tlr-cart-drawer__subtotal")).toBeVisible();
  });
});

// BACKLOG-0324 AC-12 — the buyer's note in the drawer, for a services-only cart AND a physical
// one: the field sits on the review step in the story's words, between the items and the coupon;
// the counter appears for the last 100 characters without moving anything; the field holds 500 at
// most; Back and Continue keep the text; it never reaches the cart's storage; and the checkout POST
// the browser really sends carries it. The body is OBSERVED (`waitForRequest`), never mocked: a
// cold instance then refuses with its honest world-1 answer, asserted as the test above does.
// (In this file, not its own, so it shares the module probe above rather than adding a skip.)
const NOTE_LABEL = "Note to the shop"; // BACKLOG-0370: no "(optional)" on any checkout label
const NOTE_450 = `Please leave it with the neighbour at number 12.\n${"x".repeat(450 - 49)}`;

async function canRecordCustomer(page: Page): Promise<boolean> {
  const res = await page.request.get("/api/modules/email/config");
  if (!res.ok()) return false;
  const email = (await res.json()) as {
    provider: string | null;
    default_list_ref: string | null;
  };
  return !!email.provider && !!email.default_list_ref;
}

async function noteToReview(page: Page, physical: boolean): Promise<void> {
  if (physical) {
    await openShirt(page);
    await page.locator("[data-tlr-variant]").selectOption("Large");
    await page.locator(".tlr-sellable__buy [data-tlr-cart-add]").click();
    await page.locator("[data-tlr-checkout-start]").click();
  } else {
    await page.goto(`/shop/${SERVICE_SLUG}`);
    await page.evaluate(() => window.localStorage.clear());
    await page.reload();
    await page.locator("[data-tlr-cart-buy]").click();
  }
  const consent = page.locator("[data-tlr-consent]");
  if (await consent.isVisible()) {
    await consent.getByRole("button", { name: /no thanks/i }).click();
  }
  await page.locator("[data-tlr-checkout-email]").fill("e2e-note@example.test");
  await page.locator("[data-tlr-checkout-next]").click();
  if (physical) {
    const field = (name: string) =>
      page.locator(`[data-tlr-checkout-field="${name}"]`);
    await field("name").fill("E2E Buyer");
    await field("line1").fill("84 Bellows Street");
    await field("city").fill("Northampton");
    await field("postal_code").fill("01060");
    await field("country").fill("US");
    await page.locator("[data-tlr-checkout-next]").click();
  }
  await expect(page.locator(".tlr-cart-drawer__subtotal")).toBeVisible();
}

test.describe("the buyer's note (BACKLOG-0324)", () => {
  test.beforeEach(async ({ page }) => {
    await provisionShirt(page.request);
    await provisionService(page.request);
  });

  for (const physical of [false, true]) {
    const cart = physical ? "a physical cart" : "a services-only cart";

    test(`AC-12: ${cart} carries the buyer's note from the review step into the POST`, async ({
      page,
    }) => {
      await noteToReview(page, physical);

      const note = page.getByLabel(NOTE_LABEL, { exact: true });
      await expect(note).toBeVisible();
      await expect(note).toHaveAttribute(
        "placeholder",
        "Anything we should know?",
      );
      const order = await page
        .locator(
          ".tlr-cart-drawer__lines, [data-tlr-checkout-note], #tlr-checkout-coupon",
        )
        .evaluateAll((els) =>
          els.map((e) =>
            e.matches("[data-tlr-checkout-note]")
              ? "note"
              : e.id === "tlr-checkout-coupon"
                ? "coupon"
                : "items",
          ),
        );
      expect(order).toEqual(["items", "note", "coupon"]);

      // No counter until the last 100; then `{n} left`, out of flow: nothing below it moves.
      const counter = page.locator("[data-tlr-checkout-note-counter]");
      await expect(counter).toBeHidden();
      const coupon = page.locator("#tlr-checkout-coupon");
      const couponTop = (await coupon.boundingBox())?.y;
      await note.fill(NOTE_450);
      await expect(counter).toBeVisible();
      await expect(counter).toHaveText("50 left");
      expect((await coupon.boundingBox())?.y).toBe(couponTop);

      // The field holds 500 at most: typing past the cap stops at 500.
      await note.press("End");
      await note.pressSequentially("y".repeat(60));
      expect((await note.inputValue()).length).toBe(500);
      await expect(counter).toHaveText("0 left");
      const typed = await note.inputValue();

      // Back and Continue keep the text: it lives in the checkout's state, not in the node.
      await page.locator("[data-tlr-checkout-back]").click();
      await expect(note).toHaveCount(0);
      await page.locator("[data-tlr-checkout-next]").click();
      await expect(page.getByLabel(NOTE_LABEL, { exact: true })).toHaveValue(
        typed,
      );
      const stored = await page.evaluate(() =>
        JSON.stringify(window.localStorage),
      );
      expect(stored, "never in the cart's storage").not.toContain("neighbour");

      // The POST the browser really sends carries the note as typed (the server normalises it).
      const isCheckout = (method: string, url: string) =>
        method === "POST" &&
        new URL(url).pathname === "/api/modules/ecom/checkout";
      const posted = page.waitForRequest((r) =>
        isCheckout(r.method(), r.url()),
      );
      const answered = page.waitForResponse((r) =>
        isCheckout(r.request().method(), r.url()),
      );
      await page.locator("[data-tlr-checkout-next]").click();
      const body = (await posted).postDataJSON() as { note?: string };
      expect(body.note).toBe(typed.trim());
      const res = await answered;

      if (!(await canRecordCustomer(page))) {
        // World 1, the cold instance: the honest refusal, with the cart and its note intact.
        expect(res.status()).toBe(409);
        expect(
          ((await res.json()) as { error: { code: string } }).error.code,
        ).toBe("EMAIL_LIST_NOT_CONFIGURED");
        await expect(page.locator(".tlr-checkout__error")).toContainText(
          /not finished setting up.*nothing was charged/i,
          { timeout: 15_000 },
        );
        await expect(page.getByLabel(NOTE_LABEL, { exact: true })).toHaveValue(
          typed,
        );
        return;
      }
      expect(res.status()).toBe(201);
    });
  }
});

// BACKLOG-0325 AC-15, as 0370 moved it — the gift card, end to end on a cold instance: the owner
// offers it on Shipping & Tax and sets the card box's placeholder, and a visitor in a context of
// their own (no admin session) sees "Gift?" on a physical cart's review step, after the note and
// the coupon, and never on a services-only cart; the address step is plain; ticking reveals the
// card with the shop's placeholder, Place order waits for the card, the counter reads "200 left"
// before a key is pressed, and the POST the browser really sends carries the card before the cold
// instance's world-1 refusal. Serial: the owner's settings are shared state, turned back off at the
// end and again in afterAll.
// (In this file, not its own, so it shares the module probe above rather than adding a skip.)
const GIFT_OFFER = "Offer a handwritten gift card at checkout";
const SHIPPING_TAX = "/workbench/shop/x/shipping-tax";
const CARD = "Happy birthday, Mum.\nLove, Ann";
const OWN_PLACEHOLDER = "Write the card as you'd sign it";
const GIFT_PLACEHOLDER = "Gift note placeholder";
// provisionService's band: a PUT /shipping replaces the table, so every write here restates it.
const BAND = [{ min_items: 1, max_items: null, cents: 600 }];

async function setGiftOffer(
  request: APIRequestContext,
  on: boolean,
): Promise<void> {
  const res = await request.put("/api/modules/ecom/shipping", {
    data: { tiers: BAND, gift_enabled: on, gift_placeholder: null },
  });
  await expectOk(res, "could not set the gift offer");
}

async function toShippingStep(page: Page): Promise<void> {
  await openShirt(page);
  await page.locator("[data-tlr-variant]").selectOption("Large");
  await page.locator(".tlr-sellable__buy [data-tlr-cart-add]").click();
  await page.locator("[data-tlr-checkout-start]").click();
  const consent = page.locator("[data-tlr-consent]");
  if (await consent.isVisible()) {
    await consent.getByRole("button", { name: /no thanks/i }).click();
  }
  await page.locator("[data-tlr-checkout-email]").fill("e2e-gift@example.test");
  await page.locator("[data-tlr-checkout-next]").click();
  await expect(page.locator('[data-tlr-checkout-field="line1"]')).toBeVisible();
}

/** A physical cart through the plain address step to the review step, where "Gift?" lives. */
async function toReviewStep(page: Page): Promise<void> {
  await toShippingStep(page);
  await expect(
    page.locator("[data-tlr-checkout-gift]"),
    "the address step carries no gift box (0370)",
  ).toHaveCount(0);
  const field = (name: string) => page.locator(`[data-tlr-checkout-field="${name}"]`);
  const recipient = {
    name: "Margaret Lee",
    line1: "4 Willow Bend",
    city: "Naples",
    postal_code: "34102",
    country: "US",
  };
  for (const [name, value] of Object.entries(recipient)) await field(name).fill(value);
  await expect(
    page.locator('label:has([data-tlr-checkout-field="name"]) .tlr-checkout__label'),
  ).toHaveText("Full name");
  await page.locator("[data-tlr-checkout-next]").click();
  await expect(page.locator(".tlr-cart-drawer__subtotal")).toBeVisible();
}

test.describe("the gift card (BACKLOG-0325, on the cart step since 0370)", () => {
  test.describe.configure({ mode: "serial" });

  test.beforeEach(async ({ page }) => {
    await provisionShirt(page.request);
    await provisionService(page.request);
  });

  test.afterAll(async ({ browser }) => {
    const admin = await browser.newContext({
      storageState: "e2e/.auth/admin.json",
    });
    await setGiftOffer(admin.request, false);
    await admin.close();
  });

  test("AC-15: the owner offers the gift card on Shipping & Tax, and a reload keeps it ticked", async ({
    page,
  }) => {
    await setGiftOffer(page.request, false);
    await page.goto(SHIPPING_TAX);
    await page.waitForLoadState("networkidle");
    const offer = page.getByRole("checkbox", { name: GIFT_OFFER });
    await expect(offer).not.toBeChecked();
    await offer.check();
    const saved = page.waitForResponse(
      (r) =>
        r.request().method() === "PUT" &&
        new URL(r.url()).pathname === "/api/modules/ecom/shipping",
    );
    await page.getByRole("button", { name: "Save shipping settings" }).click();
    expect((await saved).status()).toBe(200);
    await page.reload();
    await page.waitForLoadState("networkidle");
    await expect(
      page.getByRole("checkbox", { name: GIFT_OFFER }),
    ).toBeChecked();
    const storefront = await page.request.get("/api/modules/ecom/storefront");
    expect(
      ((await storefront.json()) as { gift_offered: boolean }).gift_offered,
    ).toBe(true);
  });

  test("0370 AC-7: the owner sets the card box's placeholder on Shipping & Tax", async ({
    page,
  }) => {
    await setGiftOffer(page.request, true);
    await page.goto(SHIPPING_TAX);
    await page.waitForLoadState("networkidle");
    const box = page.getByRole("textbox", { name: GIFT_PLACEHOLDER });
    await expect(box).toHaveValue("");
    await expect(box).toHaveAttribute("placeholder", "Add text for hand written note");
    await box.fill(OWN_PLACEHOLDER);
    const saved = page.waitForResponse(
      (r) =>
        r.request().method() === "PUT" &&
        new URL(r.url()).pathname === "/api/modules/ecom/shipping",
    );
    await page.getByRole("button", { name: "Save shipping settings" }).click();
    expect((await saved).status()).toBe(200);
    await page.reload();
    await page.waitForLoadState("networkidle");
    await expect(page.getByRole("textbox", { name: GIFT_PLACEHOLDER })).toHaveValue(
      OWN_PLACEHOLDER,
    );
  });

  test("AC-15 / 0370 AC-2: a visitor's physical cart offers Gift? after the note and coupon, waits for the card and POSTs it", async ({
    browser,
  }, info) => {
    const visitor = await browser.newContext({
      storageState: { cookies: [], origins: [] },
    });
    const page = await visitor.newPage();
    await toReviewStep(page);
    const gift = page.locator("[data-tlr-checkout-gift]");
    await expect(gift).toBeVisible();
    await expect(page.getByLabel("Gift?")).not.toBeChecked();
    // The third option: below the note and the coupon.
    const top = async (sel: string) => (await page.locator(sel).boundingBox())?.y ?? -1;
    expect(await top("[data-tlr-checkout-note]")).toBeLessThan(await top("#tlr-checkout-coupon"));
    expect(await top("#tlr-checkout-coupon")).toBeLessThan(await top("[data-tlr-checkout-gift]"));
    for (const label of await page.locator(".tlr-checkout__label").allTextContents()) {
      expect(label, "no checkout label says optional (0370 AC-1)").not.toMatch(/optional/i);
    }
    await expect(
      page.getByText(
        "We do not ship invoices with orders. Add a note if you want an invoice emailed to you.",
      ),
    ).toBeVisible();

    await gift.check();
    const card = page.locator("[data-tlr-checkout-card]");
    const counter = page.locator("[data-tlr-checkout-card-counter]");
    await expect(card).toBeVisible();
    await expect(card, "the shop's placeholder").toHaveAttribute("placeholder", OWN_PLACEHOLDER);
    await expect(counter).toHaveText("200 left");
    await page.locator(".tlr-cart-drawer").screenshot({ path: info.outputPath("0370-gift.png") });
    const next = page.locator("[data-tlr-checkout-next]");
    await expect(next, "Place order waits for the card").toBeDisabled();

    // Six lines at most: a seventh Enter is refused.
    await card.fill("1\n2\n3\n4\n5\n6");
    await card.press("End");
    await card.press("Enter");
    expect((await card.inputValue()).split("\n")).toHaveLength(6);

    await card.fill(CARD);
    await expect(counter).toHaveText(`${200 - CARD.length} left`);
    await expect(next).toBeEnabled();

    // Untick hides the card; a re-tick finds it as it was.
    await page.locator("[data-tlr-checkout-gift]").uncheck();
    await expect(card).toHaveCount(0);
    await page.locator("[data-tlr-checkout-gift]").check();
    await expect(page.locator("[data-tlr-checkout-card]")).toHaveValue(CARD);

    const isCheckout = (method: string, url: string) =>
      method === "POST" &&
      new URL(url).pathname === "/api/modules/ecom/checkout";
    const posted = page.waitForRequest((r) => isCheckout(r.method(), r.url()));
    const answered = page.waitForResponse((r) =>
      isCheckout(r.request().method(), r.url()),
    );
    await page.locator("[data-tlr-checkout-next]").click();
    const body = (await posted).postDataJSON() as {
      gift?: { message: string };
      shipping?: { name: string; line1: string };
    };
    expect(body.gift).toEqual({ message: CARD });
    expect(body.shipping?.name).toBe("Margaret Lee");
    expect(body.shipping?.line1).toBe("4 Willow Bend");
    const res = await answered;
    if (!(await canRecordCustomer(page))) {
      // World 1, the cold instance: the honest refusal. The gift itself was not refused.
      expect(res.status()).toBe(409);
      expect(
        ((await res.json()) as { error: { code: string } }).error.code,
      ).toBe("EMAIL_LIST_NOT_CONFIGURED");
    } else {
      expect(res.status()).toBe(201);
    }
    await visitor.close();
  });

  test("AC-15: a services-only cart is never offered the gift", async ({
    browser,
  }) => {
    const visitor = await browser.newContext({
      storageState: { cookies: [], origins: [] },
    });
    const page = await visitor.newPage();
    await page.goto(`/shop/${SERVICE_SLUG}`);
    await page.evaluate(() => window.localStorage.clear());
    await page.reload();
    const storefront = page.waitForResponse(
      (r) => new URL(r.url()).pathname === "/api/modules/ecom/storefront",
    );
    await page.locator("[data-tlr-cart-buy]").click();
    expect(
      ((await (await storefront).json()) as { gift_offered: boolean })
        .gift_offered,
    ).toBe(true);
    await page
      .locator("[data-tlr-checkout-email]")
      .fill("e2e-gift@example.test");
    await page.locator("[data-tlr-checkout-next]").click();
    await expect(page.locator(".tlr-cart-drawer__subtotal")).toBeVisible();
    await expect(page.locator("[data-tlr-checkout-gift]")).toHaveCount(0);
    await expect(page.locator("[data-tlr-checkout-card]")).toHaveCount(0);
    await visitor.close();
  });

  test("AC-15: turned back off, a physical cart has no gift box", async ({
    page,
    browser,
  }) => {
    await page.goto(SHIPPING_TAX);
    await page.waitForLoadState("networkidle");
    const offer = page.getByRole("checkbox", { name: GIFT_OFFER });
    await offer.uncheck();
    await page.getByRole("button", { name: "Save shipping settings" }).click();
    await page.reload();
    await page.waitForLoadState("networkidle");
    await expect(
      page.getByRole("checkbox", { name: GIFT_OFFER }),
    ).not.toBeChecked();

    const visitor = await browser.newContext({
      storageState: { cookies: [], origins: [] },
    });
    const shopper = await visitor.newPage();
    const storefront = shopper.waitForResponse(
      (r) => new URL(r.url()).pathname === "/api/modules/ecom/storefront",
    );
    await toReviewStep(shopper);
    expect(
      ((await (await storefront).json()) as { gift_offered: boolean })
        .gift_offered,
    ).toBe(false);
    await expect(shopper.locator("[data-tlr-checkout-gift]")).toHaveCount(0);
    await visitor.close();
  });
});

// BACKLOG-0368 + 0369 — one drawer width from the cart to the card form, and Back from the card
// form returns to the cart exactly as it was, releasing the hold.
//
// A cold instance cannot reach the card form for real: recording an order needs an ESP credential
// (EMAIL_LIST_NOT_CONFIGURED) and a processor. So this walks the REAL drawer and stubs only the
// three network edges the walk crosses — the checkout record, the payment config and the sandbox
// SDK — and observes the fourth, the release. The server half of the release (pending → lapsed,
// paid → 409, a charge in flight → 409, the last unit buyable again) is
// `modules/ecom/backend/tests/test_hold_release_0369.py`.
test.describe("the checkout drawer, cart to card and back (BACKLOG-0368, 0369)", () => {
  test.beforeEach(async ({ page }) => {
    await provisionShirt(page.request);
  });

  test("one width at every step; Back returns to the cart as it was and releases the hold", async ({
    browser,
  }, info) => {
    const visitor = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      viewport: { width: 1280, height: 800 },
    });
    const page = await visitor.newPage();
    const TXN = "7d0b1c2e-0000-4000-8000-000000000368";
    const SDK = "https://jstest.authorize.net/v1/Accept.js";
    const released: string[] = [];
    await page.route("**/api/modules/ecom/checkout", (route) =>
      route.request().method() !== "POST"
        ? route.continue()
        : route.fulfill({
            status: 201,
            contentType: "application/json",
            body: JSON.stringify({
              transaction_id: TXN, number: "E2E-0369", state: "pending_payment", currency: "USD",
              subtotal_cents: 3200, subtotal_display: "$32.00", shipping_cents: 600,
              shipping_display: "$6.00", tax_cents: 0, tax_display: null, discount_cents: 0,
              discount_display: null, coupon_code: null, shipping_waived: false,
              shipping_waived_reason: null, total_cents: 3800, total_display: "$38.00",
              lines: [], paid_line: "", receipt_emailed: false,
            }),
          }),
    );
    await page.route("**/api/modules/ecom/payments/config", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          provider: "authnet",
          script_url: SDK,
          values: { apiLoginId: "e2e-login", clientKey: "e2e-client-key" },
        }),
      }),
    );
    await page.route(SDK, (route) =>
      route.fulfill({ status: 200, contentType: "text/javascript", body: "window.Accept = { dispatchData() {} };" }),
    );
    await page.route("**/api/modules/ecom/transactions/*/release", (route) => {
      released.push(new URL(route.request().url()).pathname);
      return route.fulfill({ status: 204, body: "" });
    });

    const drawer = page.locator(".tlr-cart-drawer");
    const widths: Record<string, number> = {};
    const measure = async (step: string) => {
      widths[step] = (await drawer.boundingBox())!.width;
    };

    await openShirt(page);
    await page.locator("[data-tlr-variant]").selectOption("Large");
    await page.locator(".tlr-sellable__buy [data-tlr-cart-add]").click();
    await measure("cart");
    await page.locator("[data-tlr-checkout-start]").click();
    const consent = page.locator("[data-tlr-consent]");
    if (await consent.isVisible()) await consent.getByRole("button", { name: /no thanks/i }).click();
    await page.locator("[data-tlr-checkout-email]").fill("e2e-0369@example.test");
    await measure("email");
    await page.locator("[data-tlr-checkout-next]").click();
    for (const [name, value] of Object.entries({
      name: "E2E Buyer", line1: "84 Bellows Street", city: "Northampton", postal_code: "01060", country: "US",
    })) {
      await page.locator(`[data-tlr-checkout-field="${name}"]`).fill(value);
    }
    await measure("shipping");
    await page.locator("[data-tlr-checkout-next]").click();
    await expect(page.locator(".tlr-cart-drawer__subtotal")).toHaveText("$32.00");
    const NOTE = "Leave it with the neighbour.";
    await page.getByLabel("Note to the shop", { exact: true }).fill(NOTE);
    await page.locator("#tlr-checkout-coupon").fill("FRIEND");
    await measure("review");
    await drawer.screenshot({ path: info.outputPath("0369-review-before.png") });

    await page.locator("[data-tlr-checkout-next]").click();
    const cardNumber = page.locator("[data-tlr-pay-field]").first();
    await expect(cardNumber).toBeVisible({ timeout: 15_000 });
    await measure("payment");
    await drawer.screenshot({ path: info.outputPath("0368-payment.png") });

    // 0368 — one width, every step (within a pixel); nothing overflows the card form; the help
    // line wraps instead of widening the drawer.
    for (const [step, w] of Object.entries(widths)) {
      expect(Math.abs(w - widths.cart), `${step} ${w} vs cart ${widths.cart}`).toBeLessThanOrEqual(1);
    }
    expect(widths.cart).toBeLessThanOrEqual(400);
    const overflow = await drawer.evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    const help = page.getByText(/Your card details go straight to our payment provider/);
    const helpBox = (await help.boundingBox())!;
    const lineHeight = await help.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight));
    expect(helpBox.height, "the help line wraps").toBeGreaterThan(lineHeight * 1.5);

    // 0369 — Back is back to the cart, as it was.
    await cardNumber.fill("4111 1111 1111 1111");
    await page.getByRole("button", { name: "Back to your cart" }).click();
    // The release is awaited before the drawer moves, so wait for the review step itself first.
    await expect(page.locator("[data-tlr-checkout-next]")).toHaveText("Place order");
    await expect(page.locator(".tlr-cart-drawer__subtotal")).toHaveText("$32.00");
    expect(released).toEqual([`/api/modules/ecom/transactions/${TXN}/release`]);
    await expect(page.getByLabel("Note to the shop", { exact: true })).toHaveValue(NOTE);
    await expect(page.locator("#tlr-checkout-coupon")).toHaveValue("FRIEND");
    await expect(page.locator(".tlr-cart-drawer .tlr-cart-line"), "the cart's own line, back").toHaveCount(1);
    await expect(page.getByText("Continue to payment")).toHaveCount(0);
    await expect(page.getByText(/held for 30 minutes/)).toHaveCount(0);
    // The one difference from before, and a true one: the digits typed were thrown away.
    await expect(page.getByText("Your card details were cleared. You will re-enter them at the payment step.")).toBeVisible();
    await measure("back");
    expect(Math.abs(widths.back - widths.cart)).toBeLessThanOrEqual(1);
    // The cart itself holds the line again (the button's count, read from storage).
    const stored = await page.evaluate(() =>
      Object.keys(window.localStorage).filter((k) => k.includes("cart")).map((k) => window.localStorage.getItem(k)),
    );
    expect(stored.join("")).toContain("Large");
    await drawer.screenshot({ path: info.outputPath("0369-review-after-back.png") });
    await visitor.close();
  });

  // 0369's cold review, B1 and S3 — the HOSTED form (ADR-0060 kept it: the fallback whenever the
  // in-page mount can't start). Its Cancel used to land on a review rendered from the emptied cart
  // ($0.00, Place order disabled, "held for 30 minutes"); now it is Back. And Back while the
  // processor's form is up must NOT release: the charge runs in their frame, out of our sight.
  const hostedWalk = async (browser: Browser) => {
    const visitor = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      viewport: { width: 1280, height: 800 },
    });
    const page = await visitor.newPage();
    const TXN = "7d0b1c2e-0000-4000-8000-000000000369";
    const released: string[] = [];
    await page.route("**/api/modules/ecom/checkout", (route) =>
      route.request().method() !== "POST"
        ? route.continue()
        : route.fulfill({
            status: 201,
            contentType: "application/json",
            body: JSON.stringify({
              transaction_id: TXN, number: "E2E-B1", state: "pending_payment", currency: "USD",
              subtotal_cents: 3200, subtotal_display: "$32.00", shipping_cents: 600,
              shipping_display: "$6.00", tax_cents: 0, tax_display: null, discount_cents: 0,
              discount_display: null, coupon_code: null, shipping_waived: false,
              shipping_waived_reason: null, total_cents: 3800, total_display: "$38.00",
              lines: [], paid_line: "", receipt_emailed: false,
            }),
          }),
    );
    // The in-page mount can't start, so the drawer falls back to the hosted form.
    await page.route("**/api/modules/ecom/payments/config", (route) =>
      route.fulfill({ status: 503, contentType: "application/json", body: '{"error":{"code":"PAYMENTS_NOT_CONFIGURED"}}' }),
    );
    await page.route(`**/api/modules/ecom/transactions/${TXN}/payment-token`, (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ token: "e2e-token", form_url: "https://test.authorize.net/payment/payment" }),
      }),
    );
    await page.route("https://test.authorize.net/**", (route) =>
      route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><p>hosted form</p>" }),
    );
    await page.route("**/api/modules/ecom/transactions/*/release", (route) => {
      released.push(new URL(route.request().url()).pathname);
      return route.fulfill({ status: 204, body: "" });
    });

    await openShirt(page);
    await page.locator("[data-tlr-variant]").selectOption("Large");
    await page.locator(".tlr-sellable__buy [data-tlr-cart-add]").click();
    await page.locator("[data-tlr-checkout-start]").click();
    const consent = page.locator("[data-tlr-consent]");
    if (await consent.isVisible()) await consent.getByRole("button", { name: /no thanks/i }).click();
    await page.locator("[data-tlr-checkout-email]").fill("e2e-b1@example.test");
    await page.locator("[data-tlr-checkout-next]").click();
    for (const [name, value] of Object.entries({
      name: "E2E Buyer", line1: "84 Bellows Street", city: "Northampton", postal_code: "01060", country: "US",
    })) {
      await page.locator(`[data-tlr-checkout-field="${name}"]`).fill(value);
    }
    await page.locator("[data-tlr-checkout-next]").click();
    await page.getByLabel("Note to the shop", { exact: true }).fill("Ring twice.");
    await page.locator("[data-tlr-checkout-next]").click();
    await expect(page.locator(".tlr-checkout__frame")).toHaveCount(1, { timeout: 15_000 });
    return { page, released, TXN, close: () => visitor.close() };
  };

  const backAtTheCart = async (page: Page) => {
    await expect(page.locator("[data-tlr-checkout-next]")).toHaveText("Place order");
    await expect(page.locator("[data-tlr-checkout-next]")).toBeEnabled();
    await expect(page.locator(".tlr-cart-drawer .tlr-cart-line")).toHaveCount(1);
    await expect(page.locator(".tlr-cart-drawer__subtotal")).toHaveText("$32.00");
    await expect(page.getByLabel("Note to the shop", { exact: true })).toHaveValue("Ring twice.");
    await expect(page.getByText(/held for 30 minutes/)).toHaveCount(0);
  };

  test("B1: the hosted form's Cancel is back to the cart, and lets go of the hold", async ({ browser }) => {
    const w = await hostedWalk(browser);
    // What the relay page (served from our origin) posts when the buyer cancels in their form.
    await w.page.evaluate(() => window.postMessage("action=cancel", window.location.origin));
    await backAtTheCart(w.page);
    await expect(w.page.getByText("Payment cancelled. Nothing was charged.")).toBeVisible();
    expect(w.released).toEqual([`/api/modules/ecom/transactions/${w.TXN}/release`]);
    await w.close();
  });

  test("S3: Back while the hosted form is up returns to the cart without releasing", async ({ browser }) => {
    const w = await hostedWalk(browser);
    await w.page.getByRole("button", { name: "Back to your cart" }).click();
    await backAtTheCart(w.page);
    expect(w.released, "the charge may be running in their frame").toEqual([]);
    await w.close();
  });
});

