/**
 * BACKLOG-0448 — the storefront shows twenty a page, server-rendered, with one shared pager.
 *
 *   AC-2  no pager at twenty or fewer; "Page 1 of 2" and a Next link at twenty-one.
 *   AC-3  /shop?page=N is server-rendered and deep-linkable with JS off; each page canonical to
 *         itself, with rel prev/next.
 *   AC-4  the pager is core's IndexPager, its words "Previous" and "Next".
 *   AC-5  an old ?page past the last lands on the last page: real cards, never empty, never a 500.
 *   AC-6  a full twenty-card page's served HTML stays under the PQ-1 ceiling (25,000 tokens).
 *
 * Every read is the RAW server HTML (`request.get`), the JS-off view a crawler gets. Other specs
 * leave published sellables in the shop, so the truth for "which cards on which page" is the
 * module's own `/index` endpoint, not a count this spec assumes. Hermetic: this run's pages are
 * deleted after, and the shop pillar is put back the way it was found.
 */
import { expect, test, type APIRequestContext } from "@playwright/test";

const STAMP = Date.now().toString(36).slice(-6);
const SEEDED = 21;
const TOKEN_CEILING = 25_000; // PQ-1 / AC-BLOG04.06, measured on the served HTML
const seeded: string[] = [];
let pillarWas: string | null = null;

const strip = (s: string) => s.replace(/<!--[\s\S]*?-->/g, "");
const tokens = (html: string) => Math.ceil(html.length / 4);

async function windowOf(request: APIRequestContext, page: number) {
  const res = await request.get(`/api/modules/ecom/index?page=${page}`);
  expect(res.ok()).toBeTruthy();
  return (await res.json()) as {
    items: { title: string; slug: string }[];
    total: number;
    page: number;
    page_size: number;
  };
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ request }) => {
  test.setTimeout(60_000 + SEEDED * 2_000);
  const shop = await request.get("/api/pages/shop?preview=1");
  expect(shop.ok(), "the ecom pillar exists").toBeTruthy();
  const body = await shop.json();
  pillarWas = body.status as string;
  if (pillarWas !== "published") {
    const pub = await request.put("/api/pages/shop", {
      data: { ...body, status: "published" },
    });
    expect(pub.ok(), `publish /shop → ${pub.status()}`).toBeTruthy();
  }
  for (let i = 0; i < SEEDED; i++) {
    const slug = `win-${STAMP}-${String(i).padStart(2, "0")}`;
    const title = `Window item ${STAMP} ${String(i).padStart(2, "0")}`;
    const created = await request.post("/api/pages", {
      data: {
        slug,
        title,
        html: "",
        js: "",
        scss: "",
        nav_area: "private",
        parent_slug: "shop",
        under_module_pillar: true,
      },
    });
    expect(created.ok(), `create ${slug} → ${created.status()}`).toBeTruthy();
    seeded.push(slug);
    const pub = await request.put(`/api/pages/shop/${slug}`, {
      data: { title, html: "", js: "", scss: "", status: "published" },
    });
    expect(pub.ok(), `publish ${slug} → ${pub.status()}`).toBeTruthy();
  }
});

test.afterAll(async ({ request }) => {
  for (const slug of seeded) await request.delete(`/api/pages/shop/${slug}`);
  if (pillarWas && pillarWas !== "published") {
    const body = await (await request.get("/api/pages/shop?preview=1")).json();
    await request.put("/api/pages/shop", {
      data: { ...body, status: pillarWas },
    });
  }
});

test("AC-1..4: page 1 is the endpoint's twenty, with the counter, a Next link and its own canonical", async ({
  request,
}) => {
  const w = await windowOf(request, 1);
  expect(w.page_size).toBe(20);
  expect(w.total).toBeGreaterThan(20);
  const pages = Math.ceil(w.total / 20);
  const html = strip(await (await request.get("/shop")).text());
  for (const item of w.items) expect(html).toContain(item.title);
  // A sellable on page 2 is not on page 1.
  const second = await windowOf(request, 2);
  for (const item of second.items) expect(html).not.toContain(item.title);
  expect(html).toMatch(new RegExp(`Page\\s+1\\s+of\\s+${pages}`));
  expect(html).toContain('href="/shop?page=2"');
  expect(html).toMatch(/aria-label="Next products"[^>]*>Next →</);
  expect(html).not.toContain("Previous products");
  // Head: self-canonical, rel next, no rel prev, and exactly one canonical (core emits none).
  expect(html.match(/<link rel="canonical"/g)).toHaveLength(1);
  expect(html).toMatch(/<link rel="canonical" href="[^"]*\/shop"/);
  expect(html).toMatch(/<link rel="next" href="[^"]*\/shop\?page=2"/);
  expect(html).not.toMatch(/<link rel="prev"/);
  // AC-6: a full twenty-card page, measured where a crawler reads it.
  const t = tokens(await (await request.get("/shop")).text());
  console.log(
    `shop page 1 served HTML: ~${t} tokens (ceiling ${TOKEN_CEILING})`,
  );
  expect(t).toBeLessThan(TOKEN_CEILING);
});

test("AC-3: page 2 is server-rendered, deep-linkable, canonical to itself, with rel prev", async ({
  request,
}) => {
  const w = await windowOf(request, 2);
  const html = strip(await (await request.get("/shop?page=2")).text());
  for (const item of w.items) expect(html).toContain(item.title);
  expect(html).toMatch(/<link rel="canonical" href="[^"]*\/shop\?page=2"/);
  expect(html).toMatch(/<link rel="prev" href="[^"]*\/shop"/);
  expect(html).toMatch(/aria-label="Previous products"[^>]*>← Previous</);
  // og:url agrees with the canonical (the module's indexView).
  expect(html).toMatch(/<meta property="og:url" content="[^"]*\/shop\?page=2"/);
});

test("AC-5: an old page past the last lands on the last page, never empty, never a 500", async ({
  request,
}) => {
  const res = await request.get("/shop?page=99");
  expect(res.status()).toBe(200);
  const html = strip(await res.text());
  const last = await windowOf(request, 99);
  expect(last.items.length).toBeGreaterThan(0);
  for (const item of last.items) expect(html).toContain(item.title);
  expect(html).not.toContain("Nothing is listed for sale yet.");
});
