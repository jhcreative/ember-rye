// Unit tests for `forwardedForHeaders` — the credential surface's client-IP relay.
//
// WHY THIS FILE EXISTS. The browser never calls the backend directly (C-7), so a login
// reaches the backend with the FRONTEND CONTAINER as its socket peer. Until this helper
// existed, `core.request_context.client_ip` fell back to that peer and two per-IP
// controls quietly stopped being per-IP: `login_limiter` / `password_reset_limiter`
// (5-per-60s) collapsed into one global bucket, and every `auth.login_failed` audit row
// recorded the container's address. Found live on curationapp.com — three real failed
// logins all recorded `172.18.0.4`, which is the frontend.
//
// The second describe block is deliberately a SOURCE assertion rather than a behavioural
// one. The behaviour that matters most is "every credential route calls this", and there
// is no route-test tooling in this tree (node-only vitest, `.test.ts` only) to assert it
// through a rendered action. That is exactly the shape BACKLOG-0081/0082 names — a claim
// nothing verifies — so the check reads the routes' own source. It is cheap, it is
// non-vacuous (it fails if a route drops the spread), and it fails loudly if a route is
// renamed rather than passing silently over a file that no longer exists.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, it, expect } from "vitest";

import { forwardedForHeaders } from "./api.server";

function req(headers: Record<string, string>): Request {
  return new Request("https://example.test/login", { method: "POST", headers });
}

describe("forwardedForHeaders", () => {
  it("forwards the caller's X-Forwarded-For so the backend keys on the real client", () => {
    expect(forwardedForHeaders(req({ "x-forwarded-for": "203.0.113.7" }))).toEqual({
      "x-forwarded-for": "203.0.113.7",
    });
  });

  it("passes a proxy chain through VERBATIM — trimming it would break client_ip", () => {
    // Caddy APPENDS the peer it saw, so a client-supplied entry arrives on the LEFT and
    // the real address on the right. `client_ip` reads the Nth entry from the right; if
    // this helper "helpfully" took the first entry, a spoofed header would win.
    const spoofed = "1.2.3.4, 198.51.100.9";
    expect(forwardedForHeaders(req({ "x-forwarded-for": spoofed }))).toEqual({
      "x-forwarded-for": spoofed,
    });
  });

  it("emits NOTHING when there is no header, keeping the internal path exempt", () => {
    // RequestGuardMiddleware treats "carries XFF" as "is external" and applies
    // general_limiter (120/60s) only to those. Inventing a header here would drag the
    // header-less internal/test path into that budget.
    expect(forwardedForHeaders(req({}))).toEqual({});
  });

  it("does not forward the session cookie — that is backendHeaders' job, not this one", () => {
    const headers = forwardedForHeaders(
      req({ cookie: "tailor_session=abc", "x-forwarded-for": "203.0.113.7" }),
    );
    expect(headers).not.toHaveProperty("cookie");
  });
});

describe("every route that relays an audited or limited call carries the client IP", () => {
  // Two groups, one list, because the requirement is identical: the backend keys a
  // per-IP control on this request, so the SSR hop must not eat the address.
  //
  //   credential — routers/auth.py rate-limits AND audits on the caller's IP.
  //   admin      — routers/users.py records `actor_ip` on the write.
  //
  // The admin group is SHORT for a measured reason, not an oversight. Of the four
  // backend sites that record `actor_ip`, only user create/delete is reached through an
  // SSR proxy: `POST /api/portability/export` is called from the BROWSER
  // (`components/SiteExport.tsx`) and so already carries a real address, and
  // `PUT /api/redirects` has no frontend caller at all. That is why this fix needed no
  // decision about the general_limiter budget — nothing high-frequency is affected.
  const ROUTES = [
    "login.tsx",
    "forgot-password.tsx",
    "reset-password.tsx",
    "workbench.users.tsx",
    // BACKLOG-0265 S4: "Add redirect" is the first frontend caller of `PUT /api/redirects`,
    // which records `actor_ip` (the note above predates it).
    "workbench.audience.not-found.tsx",
  ];

  it.each(ROUTES)("%s spreads forwardedForHeaders into its backend fetch", (route) => {
    const path = fileURLToPath(new URL(`../routes/${route}`, import.meta.url));
    const source = readFileSync(path, "utf8"); // throws if the route is renamed — intended
    expect(source).toContain("forwardedForHeaders");
    expect(source).toMatch(/\.\.\.forwardedForHeaders\(request\)/);
  });
});
