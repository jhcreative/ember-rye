import { describe, expect, it } from "vitest";

import { ogTypeFromJsonLd, siteShareImageOf, socialMeta } from "./social-meta";

const rootMatches = (siteName: string, siteDomain: string) => [
  { id: "root", data: { siteName, siteDomain } },
  { id: "routes/page", data: undefined },
];

describe("socialMeta", () => {
  // BACKLOG-0103's failure mode, guarded at the shared-helper level: a real authored
  // description must win over the title fallback, not the other way around.
  it("prefers metaDescription over title", () => {
    const descriptors = socialMeta({
      matches: rootMatches("Acme", "acme.example"),
      pathname: "/about",
      title: "About",
      metaDescription: "The real, authored description.",
    });
    const og = descriptors.find((d) => "property" in d && d.property === "og:description");
    expect(og).toMatchObject({ content: "The real, authored description." });
  });

  it("falls back to title when no metaDescription is set", () => {
    const descriptors = socialMeta({
      matches: rootMatches("Acme", "acme.example"),
      pathname: "/about",
      title: "About",
      metaDescription: null,
    });
    const og = descriptors.find((d) => "property" in d && d.property === "og:description");
    expect(og).toMatchObject({ content: "About" });
  });

  // BACKLOG-0104 — canonical is site-domain + PATH ONLY, never the query string.
  it("emits a canonical link from siteDomain + pathname, dropping any query string", () => {
    const descriptors = socialMeta({
      matches: rootMatches("Acme", "acme.example"),
      pathname: "/services",
      title: "Services",
      metaDescription: "What we do.",
    });
    expect(descriptors).toContainEqual({
      tagName: "link",
      rel: "canonical",
      href: "https://acme.example/services",
    });
  });

  // PQ-5 — no domain, no absolute URL to build, so no canonical/og:url/og:image rather
  // than a broken or relative one a consumer would ignore anyway.
  it("omits canonical, og:url, and og:image when siteDomain is unset", () => {
    const descriptors = socialMeta({
      matches: rootMatches("Acme", ""),
      pathname: "/services",
      title: "Services",
      metaDescription: "What we do.",
      heroMediaId: "11111111-1111-1111-1111-111111111111",
    });
    expect(descriptors.some((d) => (d as Record<string, unknown>).rel === "canonical")).toBe(
      false,
    );
    expect(
      descriptors.some((d) => (d as Record<string, unknown>).property === "og:url"),
    ).toBe(false);
    expect(
      descriptors.some((d) => (d as Record<string, unknown>).property === "og:image"),
    ).toBe(false);
  });

  // PQ-5 — a page with neither an authored description nor a title has nothing honest to
  // put in an OG/Twitter block, so it emits none rather than an empty-content tag.
  it("emits no OG/Twitter block when there is no title and no description", () => {
    const descriptors = socialMeta({
      matches: rootMatches("Acme", "acme.example"),
      pathname: "/x",
      title: null,
      metaDescription: null,
    });
    expect(descriptors.some((d) => "property" in d)).toBe(false);
    expect(
      descriptors.some((d) =>
        String((d as Record<string, unknown>).name ?? "").startsWith("twitter:"),
      ),
    ).toBe(false);
  });

  it("builds a cropped, absolute og:image from a hero media id and upgrades the twitter card", () => {
    const descriptors = socialMeta({
      matches: rootMatches("Acme", "acme.example"),
      pathname: "/",
      title: "Home",
      metaDescription: "Welcome.",
      heroMediaId: "11111111-1111-1111-1111-111111111111",
      heroFocalX: 0.4,
      heroFocalY: 0.6,
    });
    const image = descriptors.find((d) => "property" in d && d.property === "og:image");
    expect(image).toMatchObject({
      content:
        "https://acme.example/api/media/11111111-1111-1111-1111-111111111111?w=900&ar=4x5&fx=0.4&fy=0.6",
    });
    const card = descriptors.find((d) => "name" in d && d.name === "twitter:card");
    expect(card).toMatchObject({ content: "summary_large_image" });
  });

  it("uses the plain twitter:card summary when there is no hero image", () => {
    const descriptors = socialMeta({
      matches: rootMatches("Acme", "acme.example"),
      pathname: "/about",
      title: "About",
      metaDescription: "The story.",
    });
    const card = descriptors.find((d) => "name" in d && d.name === "twitter:card");
    expect(card).toMatchObject({ content: "summary" });
  });
});

describe("omitCanonical — a mount that owns its head (BACKLOG-0199)", () => {
  it("emits NO canonical, and still emits OG/Twitter", () => {
    const out = socialMeta({
      matches: rootMatches("Acme", "acme.example"),
      pathname: "/blog",
      title: "Blog",
      metaDescription: "Posts",
      omitCanonical: true,
    });
    expect(out.find((d) => "rel" in d && d.rel === "canonical")).toBeUndefined();
    expect(out.some((d) => "property" in d && d.property === "og:title")).toBe(true);
  });

  it("without the flag the canonical is emitted as before", () => {
    const out = socialMeta({
      matches: rootMatches("Acme", "acme.example"),
      pathname: "/blog",
      title: "Blog",
      metaDescription: "Posts",
    });
    expect(out.some((d) => "rel" in d && d.rel === "canonical")).toBe(true);
  });
});

// BACKLOG-0206 — og:image falls back hero → effective cover → site share image, and og:type
// follows the page's own structured data.
describe("BACKLOG-0206 — og:image fallback order and og:type", () => {
  const matchesWith = (siteShareImage: string | null) => [
    {
      id: "root",
      data: {
        siteName: "RSB",
        siteDomain: "rockstarblends.com",
        siteShareImage,
      },
    },
    { id: "routes/page", data: undefined },
  ];
  const prop = (ds: ReturnType<typeof socialMeta>, p: string) =>
    ds.find((d) => "property" in d && d.property === p) as
      | { content: string }
      | undefined;
  const base = {
    pathname: "/shop/rockstar-woman",
    title: "Rockstar Woman",
    metaDescription: "A balm.",
  };

  it("rung 1: the hero wins when there is one", () => {
    const ds = socialMeta({
      ...base,
      matches: matchesWith("/api/site-settings/icon/a.png"),
      heroMediaId: "hero-1",
      coverMediaId: "cover-1",
    });
    expect(prop(ds, "og:image")?.content).toMatch(
      /^https:\/\/rockstarblends\.com\/api\/media\/hero-1\?/,
    );
  });

  it("rung 2: no hero → the page's effective cover (the product's picture)", () => {
    const ds = socialMeta({
      ...base,
      matches: matchesWith("/api/site-settings/icon/a.png"),
      heroMediaId: null,
      coverMediaId: "cover-1",
    });
    expect(prop(ds, "og:image")?.content).toMatch(
      /^https:\/\/rockstarblends\.com\/api\/media\/cover-1\?/,
    );
  });

  it("rung 3: no page image → the site's share image, made absolute", () => {
    const ds = socialMeta({
      ...base,
      matches: matchesWith("/api/site-settings/icon/a.png"),
    });
    expect(prop(ds, "og:image")?.content).toBe(
      "https://rockstarblends.com/api/site-settings/icon/a.png",
    );
    expect(ds).toContainEqual({
      name: "twitter:card",
      content: "summary_large_image",
    });
  });

  it("no rung has a picture → no og:image (nothing invented)", () => {
    const ds = socialMeta({ ...base, matches: matchesWith(null) });
    expect(prop(ds, "og:image")).toBeUndefined();
    expect(ds).toContainEqual({ name: "twitter:card", content: "summary" });
  });

  it("og:url equals the canonical", () => {
    const ds = socialMeta({ ...base, matches: matchesWith(null) });
    const canonical = ds.find((d) => "rel" in d && d.rel === "canonical") as {
      href: string;
    };
    expect(prop(ds, "og:url")?.content).toBe(canonical.href);
  });

  it("og:type is what the page says it is; website by default", () => {
    expect(
      prop(
        socialMeta({ ...base, matches: matchesWith(null), ogType: "product" }),
        "og:type",
      )?.content,
    ).toBe("product");
    expect(
      prop(
        socialMeta({ ...base, matches: matchesWith(null), ogType: "article" }),
        "og:type",
      )?.content,
    ).toBe("article");
    expect(
      prop(socialMeta({ ...base, matches: matchesWith(null) }), "og:type")
        ?.content,
    ).toBe("website");
  });
});

describe("ogTypeFromJsonLd (BACKLOG-0206)", () => {
  it("Product → product, even beside a BlogPosting", () => {
    expect(
      ogTypeFromJsonLd([
        JSON.stringify({ "@type": "BlogPosting" }),
        JSON.stringify({ "@type": "Product" }),
      ]),
    ).toBe("product");
  });
  it("BlogPosting / Article / NewsArticle → article", () => {
    for (const t of ["BlogPosting", "Article", "NewsArticle"]) {
      expect(ogTypeFromJsonLd([JSON.stringify({ "@type": t })])).toBe(
        "article",
      );
    }
  });
  it("an index's ItemList, a WebPage, nothing, or unparseable → website", () => {
    expect(
      ogTypeFromJsonLd([
        JSON.stringify({ "@type": "ItemList" }),
        JSON.stringify({ "@type": "WebPage" }),
      ]),
    ).toBe("website");
    expect(ogTypeFromJsonLd([])).toBe("website");
    expect(ogTypeFromJsonLd(["{not json"])).toBe("website");
  });
});

describe("siteShareImageOf (BACKLOG-0206)", () => {
  it("a raster header mark is used as is", () => {
    expect(
      siteShareImageOf({
        icon_mark: "/i/mark.png",
        icon_mark_mime: "image/png",
        apple_touch_png: "/i/at.png",
      }),
    ).toBe("/i/mark.png");
  });
  it("an SVG mark falls to the derived 180px PNG (a share card cannot show SVG)", () => {
    expect(
      siteShareImageOf({
        icon_mark: "/i/mark.svg",
        icon_mark_mime: "image/svg+xml",
        apple_touch_png: "/i/at.png",
      }),
    ).toBe("/i/at.png");
  });
  it("no icons → null", () => {
    expect(siteShareImageOf(null)).toBeNull();
    expect(siteShareImageOf({})).toBeNull();
  });
});

describe("BACKLOG-0222 — one canonical spelling per page", () => {
  const find = (ds: ReturnType<typeof socialMeta>, key: string) =>
    ds.find((d) => ("rel" in d && d.rel === key) || ("property" in d && d.property === key));

  it("a slashed path names the unslashed URL in both canonical and og:url", () => {
    const ds = socialMeta({
      matches: rootMatches("Rockstar Blends", "rockstarblends.com"),
      pathname: "/about/",
      title: "About",
      metaDescription: "Who we are.",
    });
    expect(find(ds, "canonical")).toMatchObject({ href: "https://rockstarblends.com/about" });
    expect(find(ds, "og:url")).toMatchObject({ content: "https://rockstarblends.com/about" });
  });

  it("the home stays the root with its one slash", () => {
    const ds = socialMeta({
      matches: rootMatches("Rockstar Blends", "rockstarblends.com"),
      pathname: "/",
      title: "Home",
      metaDescription: "Home.",
    });
    expect(find(ds, "canonical")).toMatchObject({ href: "https://rockstarblends.com/" });
  });
});

describe("BACKLOG-0227 — og:image:alt describes the page's own picture", () => {
  const matches = (siteShareImage: string | null) => [
    { id: "root", data: { siteName: "RSB", siteDomain: "rockstarblends.com", siteShareImage } },
    { id: "routes/page", data: undefined },
  ];
  const alt = (ds: ReturnType<typeof socialMeta>) => ({
    og: (ds.find((d) => "property" in d && d.property === "og:image:alt") as
      | { content: string }
      | undefined)?.content,
    tw: (ds.find((d) => "name" in d && d.name === "twitter:image:alt") as
      | { content: string }
      | undefined)?.content,
  });
  const base = {
    pathname: "/blog/hemp",
    title: "Hemp | Plant Medicine",
    metaDescription: "A post.",
  };

  it("the page's picture takes its description (library → placement), on og and twitter", () => {
    const ds = socialMeta({
      ...base,
      matches: matches(null),
      coverMediaId: "cover-1",
      shareImageAlt: "A flowering hemp top",
    });
    expect(alt(ds)).toEqual({ og: "A flowering hemp top", tw: "A flowering hemp top" });
  });

  it("no description on record → the title, never an invented one", () => {
    const ds = socialMeta({ ...base, matches: matches(null), heroMediaId: "hero-1" });
    expect(alt(ds).og).toBe("Hemp | Plant Medicine");
  });

  it("the site's share image gets no alt — a page's words would describe a different picture", () => {
    const ds = socialMeta({
      ...base,
      matches: matches("/api/site-settings/icon/a.png"),
      shareImageAlt: "A flowering hemp top",
    });
    expect(alt(ds)).toEqual({ og: undefined, tw: undefined });
  });

  it("no image at all → no alt", () => {
    const ds = socialMeta({ ...base, matches: matches(null) });
    expect(alt(ds).og).toBeUndefined();
  });
});

describe("BACKLOG-0226 — a page's own share title", () => {
  const titleOf = (descriptors: ReturnType<typeof socialMeta>, key: "og:title" | "twitter:title") =>
    descriptors.find(
      (d) => ("property" in d && d.property === key) || ("name" in d && d.name === key),
    );

  it("a set share title is og:title AND twitter:title; the description still reads the title", () => {
    const d = socialMeta({
      matches: rootMatches("Acme", "acme.example"),
      pathname: "/about",
      title: "About",
      shareTitle: "About Heather Reilly Hiemstra and Rockstar Blends",
      metaDescription: null,
    });
    expect(titleOf(d, "og:title")).toMatchObject({
      content: "About Heather Reilly Hiemstra and Rockstar Blends",
    });
    expect(titleOf(d, "twitter:title")).toMatchObject({
      content: "About Heather Reilly Hiemstra and Rockstar Blends",
    });
    const desc = d.find((x) => "property" in x && x.property === "og:description");
    expect(desc).toMatchObject({ content: "About" });
  });

  it("null or blank falls back to the page title, exactly as before", () => {
    for (const shareTitle of [null, undefined, ""]) {
      const d = socialMeta({
        matches: rootMatches("Acme", "acme.example"),
        pathname: "/about",
        title: "About",
        shareTitle,
        metaDescription: "x",
      });
      expect(titleOf(d, "og:title")).toMatchObject({ content: "About" });
      expect(titleOf(d, "twitter:title")).toMatchObject({ content: "About" });
    }
  });
});
