import { describe, it, expect } from "vitest";
import {
  buildRss,
  buildTagRss,
  xmlEscape,
  rfc822,
  type RssChannel,
  type RssFeedItem,
} from "./rss-feed";

// MOD-04 / ADR-0034 — the outbound tag feed's XML must be well-formed and correctly
// escaped even for trusted (admin-authored) content: a stray & or < breaks the document.

const ITEM = (over: Partial<RssFeedItem> = {}): RssFeedItem => ({
  title: "Acme",
  link: "https://acme.example",
  guid: "abc-123",
  description_text: "A provider.",
  pub_date: "2026-07-12T16:00:00Z",
  ...over,
});

describe("xmlEscape", () => {
  it("escapes all five XML metacharacters", () => {
    expect(xmlEscape(`Tom & "Jerry" <b>'x'</b>`)).toBe(
      "Tom &amp; &quot;Jerry&quot; &lt;b&gt;&apos;x&apos;&lt;/b&gt;",
    );
  });
  it("escapes & before producing entities (no double-escaping)", () => {
    // A naive order would turn < into &lt; then re-escape the & to &amp;lt;.
    expect(xmlEscape("<")).toBe("&lt;");
  });
});

describe("rfc822", () => {
  it("emits an RFC-822 date for a valid ISO string", () => {
    expect(rfc822("2026-07-12T16:00:00Z")).toBe("Sun, 12 Jul 2026 16:00:00 GMT");
  });
  it("returns '' for null or an unparseable date", () => {
    expect(rfc822(null)).toBe("");
    expect(rfc822("not-a-date")).toBe("");
  });
});

describe("buildTagRss", () => {
  const base = "https://example.com";

  it("produces a well-formed RSS 2.0 skeleton", () => {
    const xml = buildTagRss("plumbing", [ITEM()], base);
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n')).toBe(true);
    expect(xml).toContain('<rss version="2.0">');
    expect(xml).toContain("<channel>");
    expect(xml).toContain("<title>#plumbing</title>");
    expect(xml).toContain("<link>https://example.com/tag/plumbing</link>");
    expect(xml.trimEnd().endsWith("</rss>")).toBe(true);
    // Balanced item tags.
    expect((xml.match(/<item>/g) ?? []).length).toBe(1);
    expect((xml.match(/<\/item>/g) ?? []).length).toBe(1);
  });

  it("escapes metacharacters in item fields", () => {
    const xml = buildTagRss("plumbing", [ITEM({ title: "Ben & Jerry's <Co>" })], base);
    expect(xml).toContain("<title>Ben &amp; Jerry&apos;s &lt;Co&gt;</title>");
    // The raw, unescaped ampersand must never appear as a bare token.
    expect(xml).not.toContain("Ben & Jerry");
  });

  it("omits <link> for an item with no URL but always emits a guid", () => {
    const xml = buildTagRss("plumbing", [ITEM({ link: "" })], base);
    expect(xml).not.toContain("<link>https://acme");
    expect(xml).toContain('<guid isPermaLink="false">abc-123</guid>');
  });

  it("omits <pubDate> when the item has no date", () => {
    const xml = buildTagRss("plumbing", [ITEM({ pub_date: null })], base);
    expect(xml).not.toContain("<pubDate>");
  });

  it("emits a valid channel with no <item> for an empty feed", () => {
    const xml = buildTagRss("plumbing", [], base);
    expect(xml).toContain("<channel>");
    expect(xml).not.toContain("<item>");
    expect(xml.trimEnd().endsWith("</rss>")).toBe(true);
  });

  it("escapes the slug in the channel link and title", () => {
    // Slugs are validated upstream, but the serializer must not assume it.
    const xml = buildTagRss("a&b", [], base);
    expect(xml).toContain("<title>#a&amp;b</title>");
    expect(xml).toContain("<link>https://example.com/tag/a&amp;b</link>");
  });
});

// BLOG-08 / AC-08.02 — the whole-blog feed's generic serializer. Channel comes from site
// settings (title/link/description); items are pre-resolved to absolute links; no <category>.
describe("buildRss", () => {
  const CHANNEL: RssChannel = {
    title: "Acme Blog",
    link: "https://example.com/blog",
    description: "Latest posts from Acme Blog",
  };
  const ITEM = (over: Partial<RssFeedItem> = {}): RssFeedItem => ({
    title: "A Post",
    link: "https://example.com/blog/a-post",
    guid: "https://example.com/blog/a-post",
    description_text: "A summary.",
    pub_date: "2026-07-12T16:00:00Z",
    ...over,
  });

  it("produces a well-formed RSS 2.0 skeleton with a channel from site settings", () => {
    const xml = buildRss(CHANNEL, [ITEM()]);
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n')).toBe(true);
    expect(xml).toContain('<rss version="2.0">');
    expect(xml).toContain("<channel>");
    expect(xml).toContain("<title>Acme Blog</title>");
    expect(xml).toContain("<link>https://example.com/blog</link>");
    expect(xml).toContain("<description>Latest posts from Acme Blog</description>");
    expect(xml.trimEnd().endsWith("</rss>")).toBe(true);
    expect((xml.match(/<item>/g) ?? []).length).toBe(1);
    expect((xml.match(/<\/item>/g) ?? []).length).toBe(1);
  });

  it("emits the item link, guid, pubDate, description — and NO <category>", () => {
    const xml = buildRss(CHANNEL, [ITEM()]);
    expect(xml).toContain("<link>https://example.com/blog/a-post</link>");
    expect(xml).toContain('<guid isPermaLink="false">https://example.com/blog/a-post</guid>');
    expect(xml).toContain("<pubDate>Sun, 12 Jul 2026 16:00:00 GMT</pubDate>");
    expect(xml).toContain("<description>A summary.</description>");
    expect(xml).not.toContain("<category>");
  });

  it("escapes metacharacters in the channel and item fields (no double-encode)", () => {
    const xml = buildRss(
      { ...CHANNEL, title: "Ben & Jerry's <Co>" },
      [ITEM({ title: "A & B" })],
    );
    expect(xml).toContain("<title>Ben &amp; Jerry&apos;s &lt;Co&gt;</title>");
    expect(xml).toContain("<title>A &amp; B</title>");
    expect(xml).not.toContain("Ben & Jerry");
  });

  it("omits <pubDate> when the item has no date, but always emits a guid", () => {
    const xml = buildRss(CHANNEL, [ITEM({ pub_date: null })]);
    expect(xml).not.toContain("<pubDate>");
    expect(xml).toContain("<guid");
  });

  it("emits a valid channel with no <item> for an empty feed (AC-08.05)", () => {
    const xml = buildRss(CHANNEL, []);
    expect(xml).toContain("<channel>");
    expect(xml).not.toContain("<item>");
    expect(xml.trimEnd().endsWith("</rss>")).toBe(true);
  });
});
