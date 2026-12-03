// ADR-0010 Implementation 6 / AC-7 — whose icon does a tab show?
//
// The Workbench tab shows Tailor's (John accepted Jony's open item 3: "the author can tell the
// editor tab from the public tab"). A client's public site NEVER does: it shows the client's
// uploaded set (ICON-01) or, with none, the client's brand-primary dot. The client-branded
// configs below are the proof — a red brand and an uploaded set, as a real client has.

import { describe, expect, it } from "vitest";

import { TAILOR_ICON_LINKS, faviconLinks } from "./favicon-links";

const CLIENT_UPLOADED = {
  favicon_svg: "/api/site-settings/icon/favicon.svg?v=7",
  favicon_ico: "/api/site-settings/icon/favicon.ico?v=7",
  apple_touch_png: "/api/site-settings/icon/apple-touch.png?v=7",
};
const CLIENT_RED = "#B3261E";
const NONE = { favicon_svg: null, favicon_ico: null, apple_touch_png: null };

const hrefs = (links: ReturnType<typeof faviconLinks>) => links.map((l) => l.href);
const linksTailor = (links: ReturnType<typeof faviconLinks>) =>
  links.some((l) => l.href.startsWith("/_tailor/") || l.href.includes("tailor-"));

describe("a client's public page keeps the client's icon (AC-7)", () => {
  it("an uploaded set is served as-is: SVG, then .ico, then apple-touch", () => {
    const links = faviconLinks({ workbench: false, icons: CLIENT_UPLOADED, brandPrimary: CLIENT_RED });
    expect(links).toStrictEqual([
      { rel: "icon", type: "image/svg+xml", href: CLIENT_UPLOADED.favicon_svg },
      { rel: "icon", sizes: "any", href: CLIENT_UPLOADED.favicon_ico },
      { rel: "apple-touch-icon", href: CLIENT_UPLOADED.apple_touch_png },
    ]);
    expect(linksTailor(links)).toBe(false);
  });

  it("with no uploaded set, the brand-primary dot in the CLIENT's colour", () => {
    const links = faviconLinks({ workbench: false, icons: NONE, brandPrimary: CLIENT_RED });
    expect(links).toHaveLength(1);
    expect(links[0].rel).toBe("icon");
    expect(links[0].type).toBe("image/svg+xml");
    expect(decodeURIComponent(links[0].href)).toContain(`fill='${CLIENT_RED}'`);
    expect(linksTailor(links)).toBe(false);
  });

  it("an absent icon record (site-settings unreachable) is still the dot, never Tailor's", () => {
    const links = faviconLinks({ workbench: false, icons: undefined, brandPrimary: CLIENT_RED });
    expect(hrefs(links)[0]).toMatch(/^data:image\/svg\+xml,/);
    expect(linksTailor(links)).toBe(false);
  });
});

describe("the Workbench tab shows Tailor's icon", () => {
  it.each([
    ["with a client's uploaded set", CLIENT_UPLOADED],
    ["with none", NONE],
  ])("%s", (_label, icons) => {
    const links = faviconLinks({ workbench: true, icons, brandPrimary: CLIENT_RED });
    expect(links).toStrictEqual(TAILOR_ICON_LINKS);
    expect(hrefs(links).join(" ")).not.toContain("/api/site-settings/icon/");
    expect(hrefs(links).join(" ")).not.toContain(encodeURIComponent(CLIENT_RED));
  });

  it("is the .ico (pixel glyph at 16, vector from 32) and the opaque apple-touch — no SVG link, which a browser would prefer and draw closed-up at 16", () => {
    expect(TAILOR_ICON_LINKS).toStrictEqual([
      { rel: "icon", sizes: "16x16 32x32 48x48", href: "/_tailor/tailor-favicon.ico" },
      { rel: "apple-touch-icon", href: "/_tailor/tailor-apple-touch-180.png" },
    ]);
  });
});
