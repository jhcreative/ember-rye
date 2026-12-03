// BACKLOG-0450 AC-3 — a browser never sits on a `.data` URL, and the redirect that moves it
// cannot be turned into an open redirect (Orly).
//
// One truth table, run against BOTH implementations: the canonical one in
// data-url-navigation.ts and the plain-JS mirror server.js carries (the image copies server.js
// alone, so it cannot import the TS module). The mirror is read out of server.js between its
// markers and evaluated, so a drift between the two is a red test, not a review comment.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { dataUrlPagePath, isTopLevelNavigation } from "./data-url-navigation";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SERVER_JS = readFileSync(join(ROOT, "server.js"), "utf8");

type Impl = {
  dataUrlPagePath: typeof dataUrlPagePath;
  isTopLevelNavigation: typeof isTopLevelNavigation;
};

function serverMirror(): Impl {
  const begin = SERVER_JS.indexOf("// BACKLOG-0450 AC-3 mirror: begin");
  const end = SERVER_JS.indexOf("// BACKLOG-0450 AC-3 mirror: end");
  expect(begin, "server.js carries the .data mirror between its markers").toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(begin);
  return new Function(
    `${SERVER_JS.slice(begin, end)}\nreturn { dataUrlPagePath, isTopLevelNavigation };`,
  )() as Impl;
}

const PATHS: ReadonlyArray<[string, string, string | null]> = [
  // The address John landed on: the Content tab's data request → the Content tab.
  ["/workbench/the-endocannabinoid-system-here-the-whole-time/content.data", "", "/workbench/the-endocannabinoid-system-here-the-whole-time/content"],
  // The query is kept; the router's own `_routes` is not.
  ["/workbench/x/content.data", "?tab=2&_routes=root,routes/x", "/workbench/x/content?tab=2"],
  ["/blog.data", "?_routes=root", "/blog"],
  // The root's data request is the home page.
  ["/_root.data", "", "/"],
  // Not a data URL: untouched.
  ["/workbench/x/content", "", null],
  ["/rss.xml", "", null],
  ["/data", "", null],
  // OPEN REDIRECT (Orly): a scheme-relative target would leave the origin. Collapsed to a path.
  ["//evil.example.data", "", "/evil.example"],
  ["/\\evil.example.data", "", "/evil.example"],
  ["///\\\\evil.example/x.data", "", "/evil.example/x"],
  // A control character or space is refused outright: browsers strip tab/newline from a
  // Location, so `/\t/evil.example` would read as `//evil.example` after this check.
  ["/\t/evil.example.data", "", null],
  ["/\n/evil.example.data", "", null],
  ["/ /evil.example.data", "", null],
];

const HEADERS: ReadonlyArray<[Record<string, string>, boolean]> = [
  [{ "sec-fetch-mode": "navigate", accept: "text/html,application/xhtml+xml" }, true],
  // React Router's single fetch: a same-origin fetch, `*/*`.
  [{ "sec-fetch-mode": "cors", accept: "*/*" }, false],
  [{ "sec-fetch-mode": "same-origin", accept: "*/*" }, false],
  // A prefetch link (`<link rel=prefetch as=fetch>`).
  [{ "sec-fetch-mode": "no-cors", accept: "*/*" }, false],
  // Fetch Metadata wins over Accept: a fetch that happens to ask for HTML is still a fetch.
  [{ "sec-fetch-mode": "cors", accept: "text/html" }, false],
  // No Fetch Metadata (an old browser, curl -H): fall back to Accept.
  [{ accept: "text/html,*/*;q=0.8" }, true],
  [{ accept: "*/*" }, false],
  [{}, false],
];

describe.each<[string, () => Impl]>([
  ["data-url-navigation.ts", () => ({ dataUrlPagePath, isTopLevelNavigation })],
  ["server.js mirror", serverMirror],
])("BACKLOG-0450 AC-3 — %s", (_name, load) => {
  it.each(PATHS)("%s%s → %s", (pathname, search, expected) => {
    expect(load().dataUrlPagePath(pathname, search)).toBe(expected);
  });

  it.each(HEADERS)("navigation %j → %s", (headers, expected) => {
    expect(load().isTopLevelNavigation(headers)).toBe(expected);
  });

  it("never answers anything but a same-origin path", () => {
    for (const [pathname, search] of PATHS) {
      const to = load().dataUrlPagePath(pathname, search);
      if (to === null) continue;
      expect(to.startsWith("/")).toBe(true);
      expect(to[1]).not.toBe("/");
      expect(to[1]).not.toBe("\\");
    }
  });
});

describe("BACKLOG-0450 AC-3 — server.js wiring", () => {
  it("redirects with 302, before React Router, and says the answer depends on the headers", () => {
    const guard = SERVER_JS.indexOf("dataUrlNavigationGuard");
    const handler = SERVER_JS.indexOf('app.all("*", createRequestHandler');
    expect(guard).toBeGreaterThan(-1);
    expect(SERVER_JS.indexOf("app.use(dataUrlNavigationGuard)")).toBeLessThan(handler);
    const body = SERVER_JS.slice(SERVER_JS.indexOf("function dataUrlNavigationGuard"));
    expect(body).toMatch(/res\.redirect\(302,/);
    expect(body).toMatch(/Vary/);
    expect(body).toMatch(/no-store/);
  });
});

// The second door: the hydrated router itself sitting on a `.data` path. Its fetch
// (`<path>.data.data`) matches only the not-found splats, so they send it on to the page.
describe("BACKLOG-0450 AC-3 — the not-found splats send a .data location on to its page", () => {
  const loaders = [
    ["retired.tsx", () => import("../routes/retired")],
    ["workbench.not-found.tsx", () => import("../routes/workbench.not-found")],
  ] as const;

  it.each(loaders)("%s redirects /workbench/x/content.data to /workbench/x/content", async (_n, load) => {
    const { loader } = await load();
    const request = new Request("http://site.test/workbench/x/content.data?tab=2");
    const thrown = await Promise.resolve()
      .then(() => loader({ request, context: { apiUrl: "http://127.0.0.1:9" } } as never))
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(thrown).toBeInstanceOf(Response);
    const res = thrown as Response;
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/workbench/x/content?tab=2");
  });

  it("the Workbench splat answers an honest 404 for anything else", async () => {
    const { loader } = await import("../routes/workbench.not-found");
    const request = new Request("http://site.test/workbench/x/nonsense");
    const thrown = await Promise.resolve()
      .then(() => loader({ request, context: { apiUrl: "http://127.0.0.1:9" } } as never))
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect((thrown as Response).status).toBe(404);
  });
});
