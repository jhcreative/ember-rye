// BACKLOG-0500 — the nodes Tailor did not state, each tested as the schema.org shape it must be.
//
// Done-when, at the emitter:
//   1. WebSite once per page (name = the site's name, url = the origin); a BreadcrumbList on a
//      child page (Home, the pillar, the page), but only when the pillar is in a visible menu:
//      Madi's rule, structured data states only what the page shows.
//   2. a pillar and a tag hub are a CollectionPage whose mainEntity is the ItemList they state.
//   3. ProfilePage (mainEntity: the Person) and Service (provider: the site) from the page's own
//      structured data.
//   4. Organization leaves out address and telephone when they are empty, and states areaServed.
// The SSR e2e (jsonld-0500.spec.ts) reads the same nodes off a rendered page of each kind.

import { describe, expect, it } from "vitest";

import type { SiteSettingsRead } from "../api.server";
import { pageStructuredDataJsonLd } from "../page-structured-data";
import { pillarItemList } from "../pillar-jsonld";
import { orgJsonLd } from "./organization";
import {
  breadcrumbJsonLd,
  collectionPageJsonLd,
  tagHubJsonLd,
  websiteJsonLd,
} from "./site-nodes";

const ORIGIN = "https://heather-reilly.com";
const parse = (s: string | null) => (s === null ? null : JSON.parse(s));

describe("1 · WebSite", () => {
  it("names the site and its origin", () => {
    expect(websiteJsonLd("Heather Reilly", "heather-reilly.com")).toEqual({
      "@context": "https://schema.org",
      "@type": "WebSite",
      name: "Heather Reilly",
      url: `${ORIGIN}/`,
    });
  });
  it("states no url it does not have, and nothing at all without a name", () => {
    expect(websiteJsonLd("Heather Reilly", "")).toEqual({
      "@context": "https://schema.org",
      "@type": "WebSite",
      name: "Heather Reilly",
    });
    expect(websiteJsonLd("  ", "heather-reilly.com")).toBeNull();
  });
});

describe("1 · BreadcrumbList", () => {
  const crumbs = (section: string | null) =>
    parse(
      breadcrumbJsonLd({
        siteName: "Heather Reilly",
        origin: ORIGIN,
        parent: { slug: "portfolio", title: section },
        child: { slug: "life-chain", title: "Life Chain" },
      }),
    );

  it("is Home, the pillar, the page: positions from 1, absolute items", () => {
    expect(crumbs("Portfolio")).toEqual({
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        {
          "@type": "ListItem",
          position: 1,
          name: "Heather Reilly",
          item: `${ORIGIN}/`,
        },
        {
          "@type": "ListItem",
          position: 2,
          name: "Portfolio",
          item: `${ORIGIN}/portfolio`,
        },
        {
          "@type": "ListItem",
          position: 3,
          name: "Life Chain",
          item: `${ORIGIN}/portfolio/life-chain`,
        },
      ],
    });
  });

  it("says nothing when the pillar is in no menu: the trail would not be on the page", () => {
    expect(crumbs(null)).toBeNull();
  });

  it("falls back to site-relative items without an origin", () => {
    const doc = parse(
      breadcrumbJsonLd({
        siteName: "H",
        origin: null,
        parent: { slug: "portfolio", title: "Portfolio" },
        child: { slug: "life-chain", title: "Life Chain" },
      }),
    );
    expect(doc.itemListElement.map((i: { item: string }) => i.item)).toEqual([
      "/",
      "/portfolio",
      "/portfolio/life-chain",
    ]);
  });
});

describe("2 · CollectionPage", () => {
  const list = pillarItemList(
    "portfolio",
    [
      {
        slug: "life-chain",
        title: "Life Chain",
        cardMediaId: null,
        cardFocalX: null,
        cardFocalY: null,
        status: "published",
      },
    ],
    ORIGIN,
  );

  it("a pillar is a CollectionPage whose mainEntity is its ItemList", () => {
    const doc = collectionPageJsonLd({
      name: "Portfolio",
      url: `${ORIGIN}/portfolio`,
      description: "Seven pieces, each with its story.",
      itemList: list!,
    });
    expect(doc).toEqual({
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      name: "Portfolio",
      url: `${ORIGIN}/portfolio`,
      description: "Seven pieces, each with its story.",
      mainEntity: {
        "@type": "ItemList",
        itemListOrder: "https://schema.org/ItemListOrderAscending",
        numberOfItems: 1,
        itemListElement: [
          {
            "@type": "ListItem",
            position: 1,
            url: `${ORIGIN}/portfolio/life-chain`,
            name: "Life Chain",
          },
        ],
      },
    });
  });

  it("the nested ItemList carries no second @context, and an unset description is absent", () => {
    const doc = collectionPageJsonLd({
      name: "Portfolio",
      url: null,
      itemList: list!,
    });
    expect(doc.mainEntity).not.toHaveProperty("@context");
    expect(doc).not.toHaveProperty("description");
    expect(doc).not.toHaveProperty("url");
  });

  it("a tag hub is a CollectionPage of the pages it lists, in order", () => {
    const doc = parse(
      tagHubJsonLd(
        { name: "Recycled" },
        [
          {
            slug: "life-chain",
            title: "Life Chain",
            url: "/portfolio/life-chain",
          },
          { slug: "about", title: "About", url: "/about" },
        ],
        `${ORIGIN}/tag/recycled`,
        ORIGIN,
      ),
    );
    expect(doc["@type"]).toBe("CollectionPage");
    expect(doc.name).toBe("Tagged “Recycled”");
    expect(doc.url).toBe(`${ORIGIN}/tag/recycled`);
    expect(doc.mainEntity.numberOfItems).toBe(2);
    expect(doc.mainEntity.itemListElement[1]).toEqual({
      "@type": "ListItem",
      position: 2,
      url: `${ORIGIN}/about`,
      name: "About",
    });
  });

  it("an empty tag hub states no list", () => {
    expect(tagHubJsonLd({ name: "Recycled" }, [], null, ORIGIN)).toBeNull();
  });
});

describe("3 · ProfilePage and Service", () => {
  it("a ProfilePage's mainEntity is the Person it holds", () => {
    const doc = parse(
      pageStructuredDataJsonLd(
        {
          type: "ProfilePage",
          name: "Heather Reilly Hiemstra",
          job_title: "Metalsmith",
          same_as: ["https://www.instagram.com/heatherreilly"],
          image_media_id: null,
        },
        ORIGIN,
      ),
    );
    expect(doc).toEqual({
      "@context": "https://schema.org",
      "@type": "ProfilePage",
      mainEntity: {
        "@type": "Person",
        name: "Heather Reilly Hiemstra",
        jobTitle: "Metalsmith",
        sameAs: ["https://www.instagram.com/heatherreilly"],
      },
    });
  });

  it("a Service names the site as its provider, of the kind the page chose", () => {
    const service = {
      type: "Service" as const,
      name: "Custom jewelry",
      description: "A ring made to order from your own story.",
      area_served: "Worldwide",
      provider: "Organization" as const,
    };
    expect(
      parse(pageStructuredDataJsonLd(service, ORIGIN, "Heather Reilly")),
    ).toEqual({
      "@context": "https://schema.org",
      "@type": "Service",
      name: "Custom jewelry",
      description: "A ring made to order from your own story.",
      areaServed: "Worldwide",
      provider: {
        "@type": "Organization",
        name: "Heather Reilly",
        url: `${ORIGIN}/`,
      },
    });
    const person = parse(
      pageStructuredDataJsonLd(
        {
          ...service,
          provider: "Person",
          description: null,
          area_served: null,
        },
        null,
        "Heather Reilly",
      ),
    );
    expect(person).toEqual({
      "@context": "https://schema.org",
      "@type": "Service",
      name: "Custom jewelry",
      provider: { "@type": "Person", name: "Heather Reilly" },
    });
  });

  it("a Service without a site name states no provider rather than an empty one", () => {
    const doc = parse(
      pageStructuredDataJsonLd(
        {
          type: "Service",
          name: "Repairs",
          description: null,
          area_served: null,
          provider: "Organization",
        },
        ORIGIN,
        "",
      ),
    );
    expect(doc).not.toHaveProperty("provider");
  });
});

describe("4 · Organization", () => {
  const settings = (over: Partial<SiteSettingsRead>) =>
    ({ ...over }) as SiteSettingsRead;

  it("leaves out address and telephone when empty, and states areaServed", () => {
    const org = orgJsonLd(
      "Heather Reilly",
      "heather-reilly.com",
      settings({
        contact_email: "hello@heather-reilly.com",
        area_served: "Worldwide",
      }),
    );
    expect(org).toEqual({
      "@context": "https://schema.org",
      "@type": "Organization",
      name: "Heather Reilly",
      url: ORIGIN,
      email: "hello@heather-reilly.com",
      areaServed: "Worldwide",
    });
  });

  // BACKLOG-0581 — the site's brand mark (the icon set's header mark, the one logo setting a
  // site has) becomes `logo`, absolute; unset, the node is exactly as before.
  it("states the site's logo as an absolute URL when one is set", () => {
    const org = orgJsonLd(
      "Heather Reilly",
      "heather-reilly.com",
      settings({
        contact_email: "hello@heather-reilly.com",
        icon_mark: "/api/site-settings/icon/mark-abc.png",
      }),
    );
    expect(org).toHaveProperty(
      "logo",
      `${ORIGIN}/api/site-settings/icon/mark-abc.png`,
    );
  });

  // Cesar's review: an SVG mark is not a raster a knowledge panel takes everywhere, so the
  // icon set's 180px apple-touch PNG (generated from the same mark) stands in for it.
  it("states the 180px PNG for an SVG mark, and the SVG only when there is no PNG", () => {
    const svg = {
      icon_mark: "/api/site-settings/icon/mark-abc.svg",
      icon_mark_mime: "image/svg+xml",
    };
    expect(
      orgJsonLd(
        "Heather Reilly",
        "heather-reilly.com",
        settings({
          ...svg,
          apple_touch_png: "/api/site-settings/icon/apple-touch.png",
        }),
      ),
    ).toHaveProperty(
      "logo",
      `${ORIGIN}/api/site-settings/icon/apple-touch.png`,
    );
    expect(
      orgJsonLd("Heather Reilly", "heather-reilly.com", settings(svg)),
    ).toHaveProperty("logo", `${ORIGIN}/api/site-settings/icon/mark-abc.svg`);
  });

  it("states no logo when none is set, or when there is no origin to make it absolute", () => {
    const base = { contact_email: "hello@heather-reilly.com" };
    expect(
      orgJsonLd("Heather Reilly", "heather-reilly.com", settings(base)),
    ).not.toHaveProperty("logo");
    expect(
      orgJsonLd(
        "Heather Reilly",
        "",
        settings({ ...base, icon_mark: "/api/site-settings/icon/m.svg" }),
      ),
    ).not.toHaveProperty("logo");
  });

  it("an area served alone is a detail worth a node", () => {
    expect(
      orgJsonLd("H", "", settings({ area_served: "Worldwide" })),
    ).toHaveProperty("areaServed", "Worldwide");
  });
});
