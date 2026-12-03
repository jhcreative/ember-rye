// BACKLOG-0221 — a 404 names itself, asks not to be indexed, and claims no canonical URL.
// Madi F-19: `/speaking` on rockstarblends.com answered 404 with a self-canonical and a
// brand-only title.
import { describe, expect, it } from "vitest";

import { errorPageMeta } from "./error-meta";
import { meta as pageMeta } from "../routes/page";
import { meta as childMeta } from "../routes/page.child";
import { meta as tagMeta } from "../routes/tag.$slug";
import { meta as retiredMeta } from "../routes/retired";

const matches = [
  {
    id: "root",
    data: { siteName: "Rockstar Blends", siteDomain: "rockstarblends.com" },
  },
];

// A loader's thrown 404 reaches meta as an ErrorResponse; `isRouteErrorResponse` recognises it by
// shape (status, statusText, internal, data), which is what this builds.
function thrown(status: number) {
  return {
    status,
    statusText: status === 404 ? "Not Found" : "Error",
    internal: false,
    data: null,
  };
}

const notFound = thrown(404);
const serverError = thrown(500);

type Tag = Record<string, string>;
const noIndexingTags = (out: Tag[]) =>
  out.filter(
    (t) =>
      t.tagName === "link" ||
      (t.property ?? "").startsWith("og:") ||
      (t.name ?? "").startsWith("twitter:"),
  );

function args(error: unknown, pathname = "/speaking") {
  return {
    data: undefined,
    loaderData: undefined,
    matches,
    error,
    params: {},
    location: { pathname, search: "", hash: "", state: null, key: "k" },
  } as never;
}

describe("errorPageMeta (BACKLOG-0221)", () => {
  it("a 404 is titled 'Page not found • {Site}' and noindex", () => {
    expect(errorPageMeta(notFound, matches)).toEqual([
      { title: "Page not found • Rockstar Blends" },
      { name: "robots", content: "noindex" },
    ]);
  });

  it("any other error is noindex too, and says something went wrong", () => {
    expect(errorPageMeta(serverError, matches)).toEqual([
      { title: "Something went wrong • Rockstar Blends" },
      { name: "robots", content: "noindex" },
    ]);
  });
});

describe("every route that can 404 uses it — no canonical, no og:url (AC-1, AC-2)", () => {
  for (const [name, meta] of [
    ["page", pageMeta],
    ["page.child", childMeta],
    ["tag.$slug", tagMeta],
    ["retired (the splat)", retiredMeta],
  ] as const) {
    it(`${name}: a thrown 404 gets the error head`, () => {
      const out = (meta as (a: never) => Tag[])(args(notFound));
      expect(out).toContainEqual({ title: "Page not found • Rockstar Blends" });
      expect(out).toContainEqual({ name: "robots", content: "noindex" });
      expect(noIndexingTags(out)).toEqual([]);
    });
  }

  it("a real page still gets its canonical (unchanged)", () => {
    const out = pageMeta({
      ...(args(undefined, "/about") as object),
      data: {
        slug: "about",
        title: "About",
        metaDescription: "About us.",
        tags: [],
      },
    } as never) as Tag[];
    expect(out).toContainEqual({ title: "About • Rockstar Blends" });
    expect(out.some((t) => t.property === "og:url")).toBe(true);
    expect(out).not.toContainEqual({ name: "robots", content: "noindex" });
  });
});
