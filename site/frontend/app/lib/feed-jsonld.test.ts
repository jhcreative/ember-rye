import { describe, expect, it } from "vitest";

import { newsArticleJsonLd } from "./feed-jsonld";
import type { FeedDataView, FeedItemView } from "./feed-template";

function item(over: Partial<FeedItemView> = {}): FeedItemView {
  return {
    title: "Headline",
    link: "https://e.com/a",
    guid: "g",
    description_html: "<p>x</p>",
    description_text: "summary",
    pub_date: "2026-04-20T09:00:00+00:00",
    image: "https://e.com/i.jpg",
    video: null,
    ...over,
  };
}

function feed(items: FeedItemView[]): FeedDataView {
  return { name: "news", status: "ok", items, fetched_at: null };
}

describe("newsArticleJsonLd", () => {
  it("returns null for an empty feed (claims no content it doesn't have)", () => {
    expect(newsArticleJsonLd(feed([]))).toBeNull();
  });

  it("builds an ItemList of NewsArticle nodes from the items", () => {
    const json = newsArticleJsonLd(feed([item({ title: "One" }), item({ title: "Two" })]));
    expect(json).not.toBeNull();
    const doc = JSON.parse(json as string);
    expect(doc["@type"]).toBe("ItemList");
    expect(doc.itemListElement).toHaveLength(2);
    expect(doc.itemListElement[0].position).toBe(1);
    expect(doc.itemListElement[0].item["@type"]).toBe("NewsArticle");
    expect(doc.itemListElement[0].item.headline).toBe("One");
    expect(doc.itemListElement[0].item.url).toBe("https://e.com/a");
  });

  it("omits empty/null fields rather than asserting blanks", () => {
    const json = newsArticleJsonLd(feed([item({ image: null, description_text: "" })]));
    const node = JSON.parse(json as string).itemListElement[0].item;
    expect(node).not.toHaveProperty("image");
    expect(node).not.toHaveProperty("description");
    expect(node).toHaveProperty("headline");
  });

  it("escapes < so a feed value cannot terminate the <script> element", () => {
    const json = newsArticleJsonLd(feed([item({ title: "evil </script><script>alert(1)" })]));
    expect(json).not.toContain("</script>");
    expect(json).toContain("\\u003c"); // the < was escaped
    // Still valid JSON after escaping.
    expect(() => JSON.parse(json as string)).not.toThrow();
  });
});
