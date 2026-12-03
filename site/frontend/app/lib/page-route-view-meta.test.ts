// BACKLOG-0207 — the page route applies a module's filtered-view presentation to the head:
// `/blog?tag=podcast` is titled and described as the podcast collection, and its og:url is
// the view's canonical — not "Blog" a sixth time with og:url /blog beside a canonical that
// says otherwise (Madi's live audit, F-4).
import { describe, expect, it } from "vitest";

import { meta } from "../routes/page";

type MetaArgs = Parameters<typeof meta>[0];

const matches = [
  { id: "root", data: { siteName: "Rockstar Blends", siteDomain: "rockstarblends.com" } },
  { id: "routes/page", data: undefined },
] as unknown as MetaArgs["matches"];

function run(data: Record<string, unknown>, pathname = "/blog") {
  return meta({
    data,
    matches,
    location: { pathname, search: "", hash: "", state: null, key: "k" },
    params: {},
  } as unknown as MetaArgs) as Record<string, string>[];
}

const blogPage = {
  slug: "blog",
  title: "Blog",
  metaDescription: "Blog",
  moduleKey: null,
  heroMediaId: null,
  tags: [],
};

describe("page route meta — a module's filtered view (BACKLOG-0207)", () => {
  it("a view carries its own title, description and og:url", () => {
    const out = run(
      {
        ...blogPage,
        moduleIndexView: {
          title: "Blog: Podcast",
          description: "Every episode, with show notes.",
          canonicalPath: "/blog?tag=podcast",
        },
      },
      "/blog",
    );
    expect(out).toContainEqual({ title: "Blog: Podcast • Rockstar Blends" });
    expect(out).toContainEqual({ name: "description", content: "Every episode, with show notes." });
    expect(out).toContainEqual({ property: "og:title", content: "Blog: Podcast" });
    expect(out).toContainEqual({
      property: "og:url",
      content: "https://rockstarblends.com/blog?tag=podcast",
    });
  });

  it("no view → the page as authored, og:url the path (unchanged behaviour)", () => {
    const out = run(blogPage, "/blog");
    expect(out).toContainEqual({ title: "Blog • Rockstar Blends" });
    expect(out).toContainEqual({ name: "description", content: "Blog" });
    expect(out).toContainEqual({ property: "og:url", content: "https://rockstarblends.com/blog" });
  });
});
