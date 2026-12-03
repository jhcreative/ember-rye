import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { expectOk } from "./expect-response";

// BACKLOG-0500 — the SSR truth: the ld+json a crawler reads off a rendered page of each kind.
// JavaScript is OFF, so every node asserted here is in the server's HTML, not added after.
//
//   1. WebSite once on every page; a BreadcrumbList on a child page whose pillar is in a menu.
//   2. A pillar and a tag hub are a CollectionPage wrapping their ItemList.
//   3. A ProfilePage (mainEntity: the Person) and a Service (provider: the site), the Service
//      set through the Workbench's own control, not only the API.
//   4. Organization: no address or telephone when empty, `areaServed` when set.
// The shapes are pinned in app/lib/jsonld/jsonld-0500.test.ts; this proves they reach the page.
//
// Hermetic (PQ-7): its own pages and tag; the site's area served and contact details are read
// first and put back.

const PROFILE = "e2e-jsonld-about";
const SERVICE = "e2e-jsonld-custom";
const TAG = "e2e-jsonld-tag";
const PILLAR = "album-fixture"; // fixtures.setup.ts: a header pillar with four children

type Node = Record<string, unknown> & { "@type": string };

async function ldOf(page: Page, path: string): Promise<Node[]> {
  const res = await page.goto(path);
  expect(res?.status(), path).toBe(200);
  const docs = await page
    .locator('script[type="application/ld+json"]')
    .evaluateAll((els) => els.map((e) => e.textContent ?? ""));
  return docs.map((d) => JSON.parse(d) as Node);
}

const ofType = (nodes: Node[], type: string) =>
  nodes.filter((n) => n["@type"] === type);

async function ensurePage(
  request: APIRequestContext,
  slug: string,
  data: Record<string, unknown>,
) {
  if ((await request.get(`/api/pages/${slug}?preview=1`)).status() === 404) {
    await expectOk(
      await request.post("/api/pages", {
        data: {
          slug,
          title: slug,
          html: "",
          js: "",
          scss: "",
          nav_area: "private",
        },
      }),
      `could not create ${slug}`,
    );
  }
  await expectOk(
    await request.put(`/api/pages/${slug}`, {
      data: {
        html: "<p>Body.</p>",
        js: "",
        scss: "",
        content_mode: "code",
        status: "published",
        ...data,
      },
    }),
    `could not put ${slug}`,
  );
}

test.describe("BACKLOG-0500 structured data, read off the server's HTML", () => {
  test.use({ javaScriptEnabled: false });

  let restore: Record<string, unknown> = {};

  test.beforeAll(async ({ browser }) => {
    const ctx = await browser.newContext({
      storageState: "e2e/.auth/admin.json",
    });
    const request = ctx.request;
    const before = await (await request.get("/api/site-settings")).json();
    restore = {
      area_served: before.area_served ?? null,
      contact_email: before.contact_email ?? null,
      contact_phone: before.contact_phone ?? null,
      address_line1: before.address_line1 ?? null,
      address_city: before.address_city ?? null,
    };
    await expectOk(
      await request.put("/api/site-settings", {
        data: {
          area_served: "Worldwide",
          contact_email: "hello@example.com",
          contact_phone: null,
          address_line1: null,
          address_city: null,
        },
      }),
      "could not set the site's area served",
    );
    const tags = await (await request.get("/api/tags")).json();
    const list = Array.isArray(tags) ? tags : (tags.items ?? []);
    if (!list.some((t: { slug: string }) => t.slug === TAG)) {
      await expectOk(
        await request.post("/api/tags", {
          data: { slug: TAG, name: "E2E JSON-LD" },
        }),
        "could not create the tag",
      );
    }
    await ensurePage(request, PROFILE, {
      title: "Profile of Heather",
      tag_slugs: [TAG],
      structured_data: {
        type: "ProfilePage",
        name: "Heather Reilly Hiemstra",
        job_title: "Metalsmith",
        same_as: ["https://www.instagram.com/heatherreilly"],
      },
    });
    await ensurePage(request, SERVICE, {
      title: "Custom Jewelry",
      structured_data: null,
    });
    await ctx.close();
  });

  test.afterAll(async ({ browser }) => {
    const ctx = await browser.newContext({
      storageState: "e2e/.auth/admin.json",
    });
    await ctx.request.put("/api/site-settings", { data: restore });
    await ctx.close();
  });

  test("1, 4: every page states WebSite once, and the Organization without an address", async ({
    page,
  }) => {
    for (const path of [
      "/",
      `/${PILLAR}`,
      `/${PILLAR}/af-thumb`,
      `/${PROFILE}`,
    ]) {
      const nodes = await ldOf(page, path);
      const sites = ofType(nodes, "WebSite");
      expect(sites, `${path}: one WebSite`).toHaveLength(1);
      expect(typeof sites[0].name).toBe("string");
      const [org] = ofType(nodes, "Organization");
      expect(org?.areaServed, path).toBe("Worldwide");
      expect(org).not.toHaveProperty("address");
      expect(org).not.toHaveProperty("telephone");
    }
  });

  test("1: a child page under a pillar in the menu states its trail", async ({
    page,
  }) => {
    const nodes = await ldOf(page, `/${PILLAR}/af-thumb`);
    const [crumbs] = ofType(nodes, "BreadcrumbList");
    const items = crumbs.itemListElement as {
      position: number;
      name: string;
      item: string;
    }[];
    expect(items.map((i) => i.position)).toEqual([1, 2, 3]);
    expect(items[1].name).toBe("Album Fixture");
    expect(items[2].name).toBe("Thumb Cover");
    expect(items[2].item).toMatch(new RegExp(`/${PILLAR}/af-thumb$`));
    // The page shows the same trail: the pillar is a link in the header's menu.
    await expect(
      page.locator(`header a[href="/${PILLAR}"]`).first(),
    ).toBeAttached();
  });

  test("2: a pillar and a tag hub are a CollectionPage wrapping their ItemList", async ({
    page,
  }) => {
    const pillar = await ldOf(page, `/${PILLAR}`);
    expect(ofType(pillar, "ItemList"), "no loose ItemList").toHaveLength(0);
    const [collection] = ofType(pillar, "CollectionPage");
    const list = collection.mainEntity as Node & { itemListElement: unknown[] };
    expect(list["@type"]).toBe("ItemList");
    expect(list.itemListElement.length).toBeGreaterThanOrEqual(4);

    const hub = await ldOf(page, `/tag/${TAG}`);
    const [hubPage] = ofType(hub, "CollectionPage");
    const hubList = hubPage.mainEntity as Node & {
      itemListElement: { name: string }[];
    };
    expect(hubList.itemListElement.map((i) => i.name)).toContain(
      "Profile of Heather",
    );
  });

  test("3: an About page is a ProfilePage of its Person", async ({ page }) => {
    const nodes = await ldOf(page, `/${PROFILE}`);
    const [profile] = ofType(nodes, "ProfilePage");
    expect(profile.mainEntity).toEqual({
      "@type": "Person",
      name: "Heather Reilly Hiemstra",
      jobTitle: "Metalsmith",
      sameAs: ["https://www.instagram.com/heatherreilly"],
    });
    expect(
      ofType(nodes, "WebPage"),
      "described once, as a ProfilePage",
    ).toHaveLength(0);
  });
});

test("3: a Service set in the Workbench reaches the page, the site as its provider", async ({
  page,
  browser,
}) => {
  await page.goto(`/workbench/${SERVICE}`);
  await page
    .getByRole("radiogroup", { name: "This page states" })
    .getByRole("radio", { name: "Service" })
    .click();
  await page.getByLabel("Service name").fill("Custom jewelry");
  await page.getByLabel("Area served").fill("Worldwide");
  await expect
    .poll(
      async () =>
        (
          await (
            await page.request.get(`/api/pages/${SERVICE}?preview=1`)
          ).json()
        ).structured_data,
      { message: "the Workbench saves the Service", timeout: 15000 },
    )
    .toMatchObject({
      type: "Service",
      name: "Custom jewelry",
      area_served: "Worldwide",
    });

  const anon = await browser.newContext({ javaScriptEnabled: false });
  const nodes = await ldOf(await anon.newPage(), `/${SERVICE}`);
  const [service] = ofType(nodes, "Service");
  expect(service).toMatchObject({
    name: "Custom jewelry",
    areaServed: "Worldwide",
  });
  expect((service.provider as Node)["@type"]).toBe("Organization");
  expect(typeof (service.provider as Node).name).toBe("string");
  await anon.close();
});
