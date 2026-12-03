// BACKLOG-0310 AC-1/AC-2 — a blog post's lead Section draws its platform CTAs as listen pills
// (icon + label, `data-platform`), in a row the section is marked for; every other CTA, and
// every CTA on a page that has not asked for the row, renders exactly as before.
import { describe, expect, it } from "vitest";

import { platformIconSvg } from "./listen-platforms";
import { renderSection } from "./section-render";
import type { components } from "./api/types.gen";

type SectionBlock = components["schemas"]["SectionBlock"];

const cta = (label: string, href: string) => ({
  type: "cta" as const,
  label,
  href,
});

const lead = (): SectionBlock => ({
  type: "section",
  keep_narrow: false,
  content: [
    {
      type: "p",
      inlines: [{ type: "text", text: "The episode in one line." }],
    },
    cta("Listen on Spotify", "https://open.spotify.com/show/abc"),
    cta("Apple Podcasts", "https://podcasts.apple.com/us/podcast/id1"),
    cta("Audible", "https://www.audible.com/pd/B0"),
    cta("Contact us", "/contact"),
  ],
});

// renderSection(block, ids, citeNumbers, seenCiteRefs, lead, dims, listenRow)
const render = (listenRow: boolean, isLead = true) =>
  renderSection(
    lead(),
    undefined,
    undefined,
    undefined,
    isLead,
    undefined,
    listenRow,
  );

describe("renderSection — the listen row (BACKLOG-0310)", () => {
  it("marks the lead section as the listen row", () => {
    expect(render(true)).toMatch(
      /^<section class="tlr-section tlr-section--lead tlr-listen-row">/,
    );
  });

  it("draws each platform CTA as a pill: data-platform, the icon, then the label", () => {
    const html = render(true);
    expect(html).toContain(
      `<a class="tlr-cta-button tlr-cta-listen" data-platform="spotify" href="https://open.spotify.com/show/abc" target="_blank" rel="noopener noreferrer">${platformIconSvg("spotify")}Listen on Spotify</a>`,
    );
    expect(html).toContain(
      `data-platform="apple-podcasts" href="https://podcasts.apple.com/us/podcast/id1"`,
    );
    expect(html).toContain(
      `${platformIconSvg("apple-podcasts")}Apple Podcasts</a>`,
    );
    expect(html).toContain(
      `data-platform="audible" href="https://www.audible.com/pd/B0"`,
    );
    expect(html).toContain(`${platformIconSvg("audible")}Audible</a>`);
  });

  it("keeps the authored order", () => {
    const html = render(true);
    const order = [...html.matchAll(/data-platform="([a-z-]+)"/g)].map(
      (m) => m[1],
    );
    expect(order).toEqual(["spotify", "apple-podcasts", "audible"]);
    expect(html.indexOf("Audible</a>")).toBeLessThan(
      html.indexOf("Contact us"),
    );
  });

  it("leaves a non-platform CTA the brand button, byte for byte", () => {
    expect(render(true)).toContain(
      `<div class="tlr-section-cta"><a class="tlr-cta-button" href="/contact">Contact us</a></div>`,
    );
  });

  it("changes nothing when the page has not asked for the row", () => {
    const html = render(false);
    expect(html).not.toContain("tlr-listen-row");
    expect(html).not.toContain("data-platform");
    expect(html).not.toContain("<svg");
    expect(html).toContain(
      `<a class="tlr-cta-button" href="https://open.spotify.com/show/abc" target="_blank" rel="noopener noreferrer">Listen on Spotify</a>`,
    );
  });

  it("is the LEAD section's only — a later section on a listen page is unchanged", () => {
    const html = render(true, false);
    expect(html).not.toContain("tlr-listen-row");
    expect(html).not.toContain("data-platform");
  });

  it("still escapes the label inside a pill (the AC-3 net holds)", () => {
    const block: SectionBlock = {
      type: "section",
      keep_narrow: false,
      content: [
        cta(`<img src=x onerror=alert(1)>`, "https://open.spotify.com/x"),
      ],
    };
    const html = renderSection(
      block,
      undefined,
      undefined,
      undefined,
      true,
      undefined,
      true,
    );
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;</a>");
    expect(html).not.toContain("<img");
  });
});
