import { describe, expect, it } from "vitest";

import { alterationsMayRender, BARRED_PREFIXES, isAdminSurface } from "./alterations";
import { isScriptBarredPath, SCRIPT_BARRED_PREFIXES } from "./page-script";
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

// BACKLOG-0584 — one list. The site layer (CSS and JS) stayed on /ops*, /forgot-password and /reset-password, where a
// reset token sits in the URL, while 0575 already barred page scripts there. Both now read the same prefixes.
describe("the site layer renders on none of the barred surfaces (BACKLOG-0584)", () => {
  it("refuses /workbench*, /login, /ops*, /forgot-password and /reset-password, in any letter case", () => {
    for (const p of [
      "/ops",
      "/ops/design",
      "/OPS/Design",
      "/forgot-password",
      "/Forgot-Password",
      "/reset-password",
      "/reset-password/",
      "/RESET-PASSWORD",
      "/login",
      "/Workbench/pages",
    ]) {
      expect(isAdminSurface(p), p).toBe(true);
      expect(alterationsMayRender(p), p).toBe(false);
    }
    for (const p of ["/operations", "/reset-passwords", "/forgot-passwords-guide"]) {
      expect(alterationsMayRender(p), p).toBe(true);
    }
  });

  it("is the same list page scripts are barred from", () => {
    expect([...SCRIPT_BARRED_PREFIXES].sort()).toEqual([...BARRED_PREFIXES].sort());
    for (const p of BARRED_PREFIXES) expect(isScriptBarredPath(p) && isAdminSurface(p), p).toBe(true);
  });
});
