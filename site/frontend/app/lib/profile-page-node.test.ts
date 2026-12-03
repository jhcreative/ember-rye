// v1.1.6 cold review m-4: the ProfilePage stands in for the page's WebPage node (BACKLOG-0500),
// so it states what that node stated. Red on the lane head: a Text Hero About page whose h1
// ("Hi, I'm Heather") differs from its title ("About") lost the `headline` the WebPage carried,
// and a ProfilePage with a blank name dropped the WebPage while stating nothing in its place.
import { describe, expect, it } from "vitest";

import {
  ownEntityJsonLd,
  pageNodeJsonLd,
  type PageRead,
} from "./render-page-common.server";

const profile = (name: string) => ({
  type: "ProfilePage" as const,
  name,
  job_title: null,
  same_as: [],
  image_media_id: null,
});

const about = (over: Partial<PageRead>): PageRead =>
  ({
    slug: "about",
    title: "About",
    parent_slug: null,
    meta_description: "Heather Reilly Hiemstra, herbalist.",
    structured_data: profile("Heather Reilly Hiemstra"),
    ...over,
  }) as unknown as PageRead;

const noSiteName = async () => "";
const parse = (docs: string[]) => docs.map((d) => JSON.parse(d));

describe("the ProfilePage keeps the WebPage's statements (m-4)", () => {
  it("states the Text Hero headline when it differs from the title", async () => {
    const page = about({});
    expect(pageNodeJsonLd(page, null, "Hi, I'm Heather")).toEqual([]);
    const [node] = parse(
      await ownEntityJsonLd(page, noSiteName, "Hi, I'm Heather"),
    );
    expect(node["@type"]).toBe("ProfilePage");
    expect(node.headline).toBe("Hi, I'm Heather");
    expect(node.description).toBe("Heather Reilly Hiemstra, herbalist.");
  });

  it("states no headline when the h1 is the title", async () => {
    const [node] = parse(await ownEntityJsonLd(about({}), noSiteName, "About"));
    expect(node).not.toHaveProperty("headline");
  });

  it("a blank name leaves the WebPage node in place, headline and all", async () => {
    const page = about({
      structured_data: profile("  ") as PageRead["structured_data"],
    });
    expect(await ownEntityJsonLd(page, noSiteName, "Hi, I'm Heather")).toEqual(
      [],
    );
    const [node] = parse(pageNodeJsonLd(page, null, "Hi, I'm Heather"));
    expect(node).toMatchObject({
      "@type": "WebPage",
      name: "About",
      description: "Heather Reilly Hiemstra, herbalist.",
      headline: "Hi, I'm Heather",
    });
  });
});
