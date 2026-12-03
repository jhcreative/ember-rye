// NewsArticle JSON-LD for feed items (Plan 1 — AEO).
//
// The governing rule: server-side render for maximum answer-engine benefit. The
// author controls the VISIBLE markup (via the loop); the system independently
// emits schema.org structured data from the SAME normalized items, so an answer
// engine reading the page gets both the human HTML and machine-readable data —
// and they cannot drift, because both derive from one source (PQ-5 parity).
//
// SAFETY: the JSON is serialized then `<` is escaped to `<` so a feed value
// containing `</script>` or `<!--` cannot break out of the <script> element.

import type { FeedDataView } from "./feed-template";
import { serializeJsonLd } from "./jsonld/serialize";

interface NewsArticleNode {
  "@type": "NewsArticle";
  headline?: string;
  url?: string;
  datePublished?: string;
  description?: string;
  image?: string;
}

function omitEmpty(node: NewsArticleNode): NewsArticleNode {
  // Drop empty/null fields so the structured data never asserts a blank value.
  return Object.fromEntries(
    Object.entries(node).filter(([, v]) => v != null && v !== ""),
  ) as NewsArticleNode;
}

/**
 * Build an `ItemList` of `NewsArticle`s for one feed, as a `<script>`-safe JSON
 * string — or null when there are no items (emit nothing rather than an empty
 * list, so the page never claims content it doesn't have).
 */
export function newsArticleJsonLd(data: FeedDataView): string | null {
  if (data.items.length === 0) return null;
  const doc = {
    "@context": "https://schema.org",
    "@type": "ItemList",
    itemListElement: data.items.map((it, i) => ({
      "@type": "ListItem",
      position: i + 1,
      item: omitEmpty({
        "@type": "NewsArticle",
        headline: it.title,
        url: it.link,
        datePublished: it.pub_date ?? undefined,
        description: it.description_text,
        image: it.image ?? undefined,
      }),
    })),
  };
  // Escape `<` so embedded feed text cannot terminate the script element (shared guard).
  return serializeJsonLd(doc);
}
