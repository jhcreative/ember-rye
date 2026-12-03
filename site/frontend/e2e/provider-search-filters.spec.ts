import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// The public directory's filters narrow, widen and clear correctly — with ONE fetch per
// filter change and no refetch loop (BACKLOG-0244 / 0232, v0.9.95).
//
// WHY. ProviderSearch's load effect used to key on `service.join(",")`/`region.join(",")`
// behind a silenced `exhaustive-deps`, on the premise that keying on the arrays would refetch
// every render. 0232 keys it on the arrays themselves (they are state; their identity
// changes only when a toggle builds a new one). If that premise were right after all, the
// page would refetch continuously; if the list were wrong the other way, a toggle would not
// refetch at all. Both are silent in a unit test and visible here: the cards must match the
// filter semantics (OR within an axis, AND across), and each change must cost exactly one
// list request, with none while idle.
//
// SEEDED HERE through the admin API (the suite's stored session), idempotent by slug, so the
// spec is hermetic on a cold instance. Three providers across two services and three regions:
//   Ada  — kitchen · CA        Ben — bath · TX        Cy — kitchen + bath · NY

const PAGE = "/providers";
const API = "/api/modules/providers";

const SERVICES = [
  { slug: "e2e-kitchen", name: "E2E Kitchen" },
  { slug: "e2e-bath", name: "E2E Bath" },
];
const PROVIDERS = [
  { slug: "e2e-ada", name: "E2E Ada", service_slugs: ["e2e-kitchen"], region_codes: ["CA"] },
  { slug: "e2e-ben", name: "E2E Ben", service_slugs: ["e2e-bath"], region_codes: ["TX"] },
  { slug: "e2e-cy", name: "E2E Cy", service_slugs: ["e2e-kitchen", "e2e-bath"], region_codes: ["NY"] },
];

async function seed(request: APIRequestContext) {
  // Idempotent by slug: the API answers a duplicate slug with 422, so create only what is missing.
  const listed = await request.get(`${API}/services`);
  expect(listed.status(), await listed.text()).toBe(200);
  const have = new Set(((await listed.json()) as { slug: string }[]).map((s) => s.slug));
  for (const s of SERVICES.filter((x) => !have.has(x.slug))) {
    const r = await request.post(`${API}/services`, { data: s });
    expect(r.status(), await r.text()).toBe(201);
  }
  const served = await request.put(`${API}/regions/served`, { data: { region_codes: ["CA", "TX", "NY"] } });
  expect(served.status(), await served.text()).toBe(200);
  for (const p of PROVIDERS) {
    const found = await request.get(`${API}/${p.slug}`);
    const r = found.ok()
      ? await request.put(`${API}/${p.slug}`, { data: p })
      : await request.post(API, { data: p });
    expect(r.ok(), `${p.slug}: ${r.status()} ${await r.text()}`).toBeTruthy();
  }
}

const cardNames = (page: Page) => page.locator("main article h2");

/** The list requests the directory makes (the load effect), not the services/regions reads. */
function countListRequests(page: Page): { n: number } {
  const counter = { n: 0 };
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (r.method() === "GET" && u.pathname === API) counter.n++;
  });
  return counter;
}

async function expectCards(page: Page, names: string[]) {
  await expect(async () => {
    const shown = (await cardNames(page).allInnerTexts()).map((t) => t.trim()).filter((t) => t.startsWith("E2E "));
    expect(shown.sort()).toEqual([...names].sort());
  }).toPass({ timeout: 10000 });
}

test.describe.configure({ mode: "serial" });

test("filters narrow (AND across), widen (OR within) and clear — one fetch per change, none while idle", async ({
  page,
}) => {
  test.setTimeout(90000);
  await seed(page.request);

  const lists = countListRequests(page);
  await page.goto(PAGE);
  await expectCards(page, ["E2E Ada", "E2E Ben", "E2E Cy"]);

  const services = page.getByRole("group", { name: "Filter by service" });
  const locations = page.getByRole("group", { name: "Filter by location" });

  // Idle: after the first load, nothing refetches on its own.
  await page.waitForTimeout(1500);
  const afterLoad = lists.n;
  expect(afterLoad, "the initial load should be one list request").toBeGreaterThanOrEqual(1);
  await page.waitForTimeout(1500);
  expect(lists.n, "the directory refetched while idle").toBe(afterLoad);

  const step = async (click: () => Promise<void>, expected: string[]) => {
    const before = lists.n;
    await click();
    await expectCards(page, expected);
    await page.waitForTimeout(800);
    expect(lists.n - before, "each filter change should cost exactly one list request").toBe(1);
  };

  await step(() => services.getByRole("button", { name: "E2E Kitchen" }).click(), ["E2E Ada", "E2E Cy"]);
  await expect(services.getByRole("button", { name: "E2E Kitchen" })).toHaveAttribute("aria-pressed", "true");
  // OR within the axis.
  await step(() => services.getByRole("button", { name: "E2E Bath" }).click(), ["E2E Ada", "E2E Ben", "E2E Cy"]);
  // AND across axes.
  await step(() => locations.getByRole("button", { name: /california/i }).click(), ["E2E Ada"]);
  await step(() => locations.getByRole("button", { name: /texas/i }).click(), ["E2E Ada", "E2E Ben"]);
  // Clearing an axis is one change too.
  await step(() => services.getByRole("button", { name: "Everyone" }).click(), ["E2E Ada", "E2E Ben"]);
  await step(() => locations.getByRole("button", { name: "All Locations" }).click(), ["E2E Ada", "E2E Ben", "E2E Cy"]);
  await expect(locations.getByRole("button", { name: "All Locations" })).toHaveAttribute("aria-pressed", "true");

  // And idle again at the end.
  const settled = lists.n;
  await page.waitForTimeout(1500);
  expect(lists.n, "the directory refetched while idle after clearing").toBe(settled);
});

// BACKLOG-0563 #2: the sticky header's echo of the reset reads "Everyone", like the row's own chip.
// The echo is aria-hidden (the row below speaks for it), so it is found by that, inside main.
test("the sticky header echoes the unfiltered service axis as \"Everyone\" (BACKLOG-0563)", async ({ page }) => {
  await seed(page.request);
  await page.goto(PAGE);
  await expectCards(page, ["E2E Ada", "E2E Ben", "E2E Cy"]);
  const echo = page.locator('[aria-hidden="true"]').filter({ hasText: "Providers" }).filter({ hasText: "Everyone" });
  await expect(echo).toHaveCount(1);
  await expect(echo.getByText("Everyone", { exact: true })).toHaveCount(1);
  await expect(echo.getByText("All Services", { exact: true })).toHaveCount(0);
});
