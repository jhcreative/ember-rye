/**
 * BACKLOG-0184 — a retired URL of three or more segments reaches the redirect resolver.
 * BACKLOG-0202 — and a retired `/tag/{slug}` reaches it before the tag route's fallback.
 *
 * Hermetic (PQ-7): the rules are written through the editor's own bulk-upsert (idempotent),
 * the old paths are ones no page can own (a reserved `the-blog` prefix nothing scaffolds),
 * and the assertion is the response the browser gets: a 301 whose Location is the rule's
 * target, at one, two and three segments — and the honest 404 on a deep path with no rule.
 */
import { test, expect } from "@playwright/test";

const RULES = [
  { old_path: "/e2e-retired-one", new_path: "/about" },
  { old_path: "/the-blog-e2e/two", new_path: "/about" },
  { old_path: "/the-blog-e2e/category/science", new_path: "/about" },
  { old_path: "/the-blog-e2e/author/heather/page/3", new_path: "/about" },
  // BACKLOG-0202 AC-1 — a path under a route that owns its own not-found fallback. The tag route
  // answered first (302 → home) and this row was never read; now the row answers.
  { old_path: "/tag/e2e-retired-tag", new_path: "/about" },
];

test.describe("retired URLs at every depth", () => {
  test.beforeAll(async ({ request }) => {
    const put = await request.put("/api/redirects", { data: { rules: RULES } });
    expect(put.status(), await put.text()).toBe(200);
  });

  for (const rule of RULES) {
    test(`${rule.old_path} → 301 ${rule.new_path}`, async ({ request }) => {
      const res = await request.get(rule.old_path, { maxRedirects: 0 });
      expect(res.status(), await res.text()).toBe(301);
      expect(res.headers()["location"]).toBe(rule.new_path);
    });
  }

  test("a dead tag with no rule is an honest 404, never a 302 home (BACKLOG-0202 AC-2)", async ({
    request,
  }) => {
    const res = await request.get("/tag/e2e-no-such-tag", { maxRedirects: 0 });
    expect(res.status()).toBe(404);
  });

  test("a deep path with no rule is an honest 404, never home", async ({ request }) => {
    const res = await request.get("/the-blog-e2e/category/nothing-here", { maxRedirects: 0 });
    expect(res.status()).toBe(404);
  });
});
