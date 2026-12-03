import { describe, expect, it } from "vitest";

import { alterationsMayRender, isAdminSurface } from "./alterations";
import { buildIife, buildSiteIife } from "./scope-client";

// ADR-0076 — the admin surface is not alterable. This is the pure half of that guarantee;
// the rendered half is proven by e2e against a real instance, because a predicate can be
// right while the component that calls it is wrong.
describe("the alteration emission boundary", () => {
  it("refuses every admin surface, including nested and trailing-slash forms", () => {
    for (const p of [
      "/login",
      "/login/",
      "/workbench",
      "/workbench/",
      "/workbench/site",
      "/workbench/alterations",
      "/workbench/some-page/media",
    ]) {
      expect(isAdminSurface(p), `${p} was treated as public`).toBe(true);
      expect(alterationsMayRender(p)).toBe(false);
    }
  });

  it("allows public routes, including ones that merely start with an admin word", () => {
    // The prefix match is on a path SEGMENT, not a string prefix. A client page at
    // `/workbenches` or `/logins` is ordinary content and must still get its alterations —
    // a naive startsWith would silently strip a client's own styling from their own page.
    for (const p of ["/", "/about", "/workbenches", "/login-help", "/blog/a-post"]) {
      expect(isAdminSurface(p), `${p} was treated as admin`).toBe(false);
      expect(alterationsMayRender(p)).toBe(true);
    }
  });
});

// ALT-02 AC-3 — the site JS wrapper. The pure half; that it actually RUNS on a public route
// and never on an admin one is e2e's job against a real instance.
describe("the site-scope JS wrapper", () => {
  it("hands the author the document element, not a per-page region", () => {
    // The distinction is the whole reason this is not `buildIife`. A per-page root is ABSENT
    // on any route that is not a rendered page, so the author's code would run with
    // `root === null` and quietly do nothing on exactly the routes they were promised.
    const wrapped = buildSiteIife('root.dataset.x = "1";');
    expect(wrapped).toContain("document.documentElement");
    expect(wrapped).not.toContain("data-page");
    expect(buildIife('root.dataset.x = "1";', "about")).toContain('[data-page="about"]');
  });

  it("wraps the body so an author's declarations cannot collide with the page", () => {
    const wrapped = buildSiteIife("const total = 1;");
    expect(wrapped.startsWith("(function(root){")).toBe(true);
    expect(wrapped.trimEnd().endsWith(")(document.documentElement);")).toBe(true);
    expect(wrapped).toContain("const total = 1;");
    // The author's binding is inside the function, so it cannot collide with a page's own
    // `total` — the point of the wrapper. Evaluated, not pattern-matched.
    expect(() => new Function(`${wrapped}\nvar total = 2;`)).not.toThrow();
  });
});

describe("isAdminSurface ignores case, as the router does (Orly's N1, v1.1.10)", () => {
  it("keeps the site layer off /Login, /LOGIN and /WORKBENCH/pages", () => {
    for (const p of ["/Login", "/LOGIN", "/WORKBENCH", "/Workbench/pages"]) {
      expect(isAdminSurface(p), p).toBe(true);
      expect(alterationsMayRender(p), p).toBe(false);
    }
    expect(alterationsMayRender("/Logins")).toBe(true);
  });
});
