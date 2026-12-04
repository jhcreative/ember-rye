import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryRouter, RouterProvider } from "react-router";
import { describe, expect, it } from "vitest";

import { PageView } from "../page-view";

// BACKLOG-0594 — what the server writes for a photo hero, and that nothing else changes.
//   done-when 2: the first frame's ground is the preview (inline, on the hero root).
//   done-when 5: one preload per rung, each URL the CSS names under the same media.
//   done-when 7: the preview is small, and a page without a photo hero is byte-identical.
//   done-when 8: the Text Banner and a Text Hero without a photo are unchanged.

const ID = "4208afc1-3722-44fc-a742-75be7ca52c80";
const URI = "data:image/webp;base64," + "A".repeat(400);
const PREVIEW = {
  desktop: { uri: URI, tone: "#2a2b2c" },
  phone: { uri: URI.replace("AAAA", "BBBB"), tone: "#3a3b3c" },
};

type Props = Record<string, unknown>;
function render(props: Props) {
  const view = createElement(PageView, {
    slug: "home",
    title: "Home",
    html: "<p>Body</p>",
    css: "",
    iife: "",
    nonce: "n0nce",
    ...props,
  } as never);
  const router = createMemoryRouter([{ path: "*", element: view }], { initialEntries: ["/"] });
  return renderToStaticMarkup(createElement(RouterProvider, { router }));
}

const imageHero = { heroLayout: "image_hero", heroMediaId: ID, heroFocalX: 0.3, heroFocalY: 0.4 };

describe("a photo hero with a preview", () => {
  const html = render({ ...imageHero, heroPreview: PREVIEW });

  it("paints the preview over its tone in the first frame, on the hero root itself", () => {
    expect(html).toMatch(/<section class="tlr-hero"[^>]*data-hero-photo=""/);
    expect(html).toContain(`--hero-preview:url(&quot;${URI}&quot;)`);
    expect(html).toContain("--hero-tone:#2a2b2c");
    expect(html).toContain("--hero-tone-mobile:#3a3b3c");
    expect(html).not.toContain("--hero-img:"); // the photo is the rung rules', not the old variable's
  });

  it("preloads each rung once, with the media the rung rule is under", () => {
    const preloads = [...html.matchAll(/<link rel="preload" as="image" href="([^"]+)" media="([^"]+)"/g)];
    expect(preloads).toHaveLength(6);
    const css = /<style data-tlr-hero-photo="">([\s\S]*?)<\/style>/.exec(html)?.[1] ?? "";
    for (const [, href, media] of preloads) {
      const unescaped = (s: string) => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
      expect(unescaped(css)).toContain(`@media ${unescaped(media)}{.tlr-hero[data-hero-photo] .tlr-hero__image::before{background-image:url("${unescaped(href)}")}}`);
    }
    expect(html).not.toContain("w=1600&amp;use=hero");
  });

  it("runs the reveal right after the hero, under the page's nonce", () => {
    expect(html).toMatch(/<\/section><script nonce="n0nce" data-tlr-hero-reveal="">/);
  });

  it("adds no more than 2 KB of preview per crop", () => {
    for (const crop of [PREVIEW.desktop, PREVIEW.phone]) expect(crop.uri.length).toBeLessThan(2048);
  });

  it("does the same for a Text Hero over a photo (johnhiemstra.com's home is one)", () => {
    const text = render({
      heroLayout: "text_hero",
      heroMediaId: ID,
      heroText: { eyebrow: "", headline: "Made to measure", paragraphs: [], cta: null },
      heroPreview: PREVIEW,
    });
    expect(text).toMatch(/<section class="tlr-hero tlr-hero--text"[^>]*data-hero-photo=""/);
    expect(text).toContain('data-tlr-hero-reveal=""');
  });
});

describe("everything else is byte for byte what it was", () => {
  it("a photo hero without a preview yet keeps today's single preload and no reveal", () => {
    const before = render(imageHero);
    expect(render({ ...imageHero, heroPreview: null })).toBe(before);
    expect(before).toContain("w=1600&amp;use=hero");
    expect(before).not.toContain("data-hero-photo");
  });

  it("a page with no hero, a Text Banner and a Text Hero without a photo ignore a preview", () => {
    const banner = {
      heroLayout: "text_banner",
      heroMediaId: ID,
      heroText: { eyebrow: "", headline: "Band", paragraphs: [], cta: null },
    };
    const bare = {
      heroLayout: "text_hero",
      heroText: { eyebrow: "", headline: "Words", paragraphs: [], cta: null },
    };
    for (const props of [{}, banner, bare] as Props[]) {
      expect(render({ ...props, heroPreview: PREVIEW })).toBe(render(props));
    }
  });
});
