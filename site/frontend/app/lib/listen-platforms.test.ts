// BACKLOG-0310 AC-5 — host → platform is pure and pinned, and the editor's icon is the public
// icon (AC-3/AC-4: one source, byte-for-byte).
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ListenIcon } from "../components/section/ListenIcon";
import {
  LISTEN_PLATFORMS,
  platformIconSvg,
  platformOf,
} from "./listen-platforms";

describe("platformOf — the AC-1 hosts", () => {
  it.each([
    ["https://open.spotify.com/show/2fjk3", "spotify"],
    ["https://spotify.com/x", "spotify"],
    ["https://podcasts.apple.com/us/podcast/id123", "apple-podcasts"],
    ["https://www.audible.com/pd/B0C", "audible"],
    ["https://audible.co.uk/pd/B0C", "audible"],
    ["https://www.amazon.com/dp/B0C", "audible"],
    ["https://music.amazon.com/podcasts/abc", "audible"],
    ["https://www.amazon.com.au/dp/B0C", "audible"],
    ["https://amazon.de/x", "audible"],
    ["https://www.youtube.com/watch?v=abc", "youtube"],
    ["https://m.youtube.com/watch?v=abc", "youtube"],
    ["https://music.youtube.com/playlist?list=x", "youtube"],
    ["https://youtu.be/abc", "youtube"],
  ])("%s → %s", (href, platform) => {
    expect(platformOf(href)).toBe(platform);
  });

  it("is case-insensitive and tolerates whitespace and a trailing dot", () => {
    expect(platformOf("  HTTPS://OPEN.SPOTIFY.COM/show/x  ")).toBe("spotify");
    expect(platformOf("https://Podcasts.Apple.Com/us/podcast/x")).toBe(
      "apple-podcasts",
    );
    expect(platformOf("https://open.spotify.com./show/x")).toBe("spotify");
  });
});

describe("platformOf — unknown is none", () => {
  it.each([
    [""],
    [null],
    [undefined],
    ["not a url"],
    ["/contact"],
    ["#listen"],
    ["javascript:alert(1)"],
    ["mailto:hi@spotify.com"],
    ["https://example.com/"],
    // A platform name anywhere but the host does not count.
    ["https://example.com/?u=open.spotify.com"],
    ["https://example.com/open.spotify.com"],
    // Label-aligned: a lookalike domain is not the platform.
    ["https://notspotify.com/x"],
    ["https://spotify.com.evil.net/x"],
    ["https://audible.evil.com/x"],
    ["https://amazon.com.evil.net/x"],
    ["https://notyoutube.com/x"],
    // Apple's other services are not podcasts.
    ["https://music.apple.com/us/album/x"],
    ["https://apple.com/podcasts"],
  ])("%s → null", (href) => {
    expect(platformOf(href as string | null | undefined)).toBeNull();
  });
});

describe("the listen icon — one drawing, two renderers", () => {
  it.each(LISTEN_PLATFORMS.map((p) => [p]))(
    "%s: the editor's <ListenIcon> is the public string",
    (p) => {
      const editor = renderToStaticMarkup(
        createElement(ListenIcon, { platform: p }),
      );
      expect(editor).toBe(platformIconSvg(p));
    },
  );

  it("is decorative, inline and self-contained (no fetch, no id, no script)", () => {
    for (const p of LISTEN_PLATFORMS) {
      const svg = platformIconSvg(p);
      expect(svg).toMatch(
        /^<svg class="tlr-cta-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"/,
      );
      expect(svg).not.toMatch(/href|url\(|id=|<script|<image/i);
      expect(svg).toContain('stroke="currentColor"');
    }
  });
});
