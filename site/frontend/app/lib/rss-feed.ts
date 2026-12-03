// Outbound tag-syndication RSS builder (MOD-04, ADR-0034). Pure string building,
// extracted from the /rss/tag/:slug resource route so the correctness-critical part —
// well-formed, correctly-escaped XML — is unit-testable without a loader/fetch. The
// route stays a thin fetch + 404 shell around buildTagRss().
//
// Trusted content (admin-authored providers) → no bleach; the ONLY job here is correct
// emission. Even trusted text MUST be XML-escaped: a `&` or `<` in a provider name
// breaks the document otherwise (PQ-5 — honest, valid output).

export interface RssFeedItem {
  title: string;
  link: string;
  guid: string;
  description_text: string;
  pub_date: string | null;
}

// XML-escape a value for a text node / attribute.
export function xmlEscape(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

// RSS pubDate is RFC 822; toUTCString() emits it ("Sat, 12 Jul 2026 16:00:00 GMT").
// An absent or unparseable date yields "" so the caller omits the <pubDate> element.
export function rfc822(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return isNaN(d.getTime()) ? "" : d.toUTCString();
}

// A feed channel's identity (title / link / description). The generic buildRss() takes this so
// a non-tag feed (BLOG-08's whole-blog feed) supplies its own channel from site settings —
// unlike buildTagRss(), whose channel is derived from the tag slug.
export interface RssChannel {
  title: string;
  link: string;
  description: string;
}

// Build a well-formed RSS 2.0 document for an arbitrary channel (BLOG-08). Generic sibling of
// buildTagRss(): the caller supplies the channel identity and per-item records (with absolute
// links already resolved); no <category> is emitted (that is a tag-feed concept). Every text
// node is XML-escaped (trusted-by-render, but a stray & or < still breaks the document —
// PQ-5). An empty `items` yields a valid channel with no <item> (honest empty, AC-08.05).
export function buildRss(channel: RssChannel, items: RssFeedItem[]): string {
  const itemXml = items
    .map((it) => {
      const parts = [
        `      <title>${xmlEscape(it.title)}</title>`,
        it.link ? `      <link>${xmlEscape(it.link)}</link>` : "",
        `      <guid isPermaLink="false">${xmlEscape(it.guid)}</guid>`,
        it.pub_date ? `      <pubDate>${xmlEscape(rfc822(it.pub_date))}</pubDate>` : "",
        it.description_text
          ? `      <description>${xmlEscape(it.description_text)}</description>`
          : "",
      ].filter(Boolean);
      return `    <item>\n${parts.join("\n")}\n    </item>`;
    })
    .join("\n");

  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<rss version="2.0">\n` +
    `  <channel>\n` +
    `    <title>${xmlEscape(channel.title)}</title>\n` +
    `    <link>${xmlEscape(channel.link)}</link>\n` +
    `    <description>${xmlEscape(channel.description)}</description>\n` +
    (itemXml ? `${itemXml}\n` : "") +
    `  </channel>\n` +
    `</rss>\n`
  );
}

// Build a well-formed RSS 2.0 document for a core tag. `base` is the public site origin
// (e.g. "https://example.com") used for the channel link; item links are the providers'
// own URLs and are emitted only when present (an unlinked item is honest, PQ-5).
export function buildTagRss(slug: string, items: RssFeedItem[], base: string): string {
  const itemXml = items
    .map((it) => {
      const parts = [
        `      <title>${xmlEscape(it.title)}</title>`,
        it.link ? `      <link>${xmlEscape(it.link)}</link>` : "",
        `      <guid isPermaLink="false">${xmlEscape(it.guid)}</guid>`,
        it.pub_date ? `      <pubDate>${xmlEscape(rfc822(it.pub_date))}</pubDate>` : "",
        it.description_text
          ? `      <description>${xmlEscape(it.description_text)}</description>`
          : "",
        `      <category>${xmlEscape(slug)}</category>`,
      ].filter(Boolean);
      return `    <item>\n${parts.join("\n")}\n    </item>`;
    })
    .join("\n");

  const channelLink = `${base}/tag/${xmlEscape(slug)}`;
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<rss version="2.0">\n` +
    `  <channel>\n` +
    `    <title>${xmlEscape(`#${slug}`)}</title>\n` +
    `    <link>${channelLink}</link>\n` +
    `    <description>${xmlEscape(`Items tagged #${slug}`)}</description>\n` +
    (itemXml ? `${itemXml}\n` : "") +
    `  </channel>\n` +
    `</rss>\n`
  );
}
