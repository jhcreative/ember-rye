// Logicless feed-loop expander (Plan 1 — universal RSS reader).
//
// This is the mechanism behind "write a loop in the HTML editor." The author
// writes, inside a page's html buffer:
//
//   {{#feed.news}}
//     <article><a href="{{link}}">{{title}}</a>
//     <time datetime="{{pub_date}}">{{pub_date_text}}</time>{{{description_html}}}</article>
//   {{/feed.news}}
//
//   {{^feed.news}}<p>No news yet.</p>{{/feed.news}}   <!-- shown when empty -->
//
// and the server expands it against the fetched feed items before scoping +
// rendering. It is deliberately LOGICLESS (Mustache subset): section loops,
// inverted (empty) sections, and field substitution — no conditionals or
// expressions, so it can never become a template-injection surface. Same family
// as the team's Handlebars/theme-object skill.
//
// SAFETY: `{{field}}` HTML-escapes its value (default, XSS-safe). `{{{field}}}`
// is raw and is intended ONLY for `description_html`, which the BACKEND has
// already bleach-sanitized. The page html buffer itself is admin-authored
// (trusted, ADR-0005); only the feed *values* are third-party, and those flow in
// through escaped/sanitized fields — so this expansion does not widen the trust
// boundary beyond the one sanitized field.

export interface FeedItemView {
  title: string;
  link: string;
  guid: string;
  description_html: string;
  description_text: string;
  pub_date: string | null;
  image: string | null;
  video: string | null;
}

export interface FeedDataView {
  name: string;
  status: "ok" | "empty" | "stale" | "error";
  items: FeedItemView[];
  fetched_at: string | null;
}

// The fields a loop can reference. Unknown tokens are left untouched (so a typo
// is visible to the author rather than silently blanked).
const FIELD_KEYS: (keyof FeedItemView)[] = [
  "title",
  "link",
  "guid",
  "description_html",
  "description_text",
  "pub_date",
  "image",
  "video",
];

// One house date form for every feed (BACKLOG-0315, Nathan 2026-10-02): "July 23, 2026", the
// UTC date. Parsed and named by hand rather than through Date.parse or Intl, so the server
// render and the browser's hydration cannot produce different text.
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const ISO_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

export function formatFeedDate(iso: string | null): string {
  const m = iso ? ISO_RE.exec(iso.trim()) : null;
  if (!m) return "";
  const [, y, mo, d, h = "0", mi = "0", s = "0", zone = "Z"] = m;
  const month = Number(mo) - 1;
  const day = Number(d);
  const probe = new Date(Date.UTC(Number(y), month, day));
  if (probe.getUTCMonth() !== month || probe.getUTCDate() !== day) return "";
  let offsetMin = 0;
  if (zone !== "Z") {
    const digits = zone.replace(":", "");
    const minutes = Number(digits.slice(1, 3)) * 60 + Number(digits.slice(3, 5));
    offsetMin = digits[0] === "-" ? -minutes : minutes;
  }
  const t = new Date(
    Date.UTC(Number(y), month, day, Number(h), Number(mi) - offsetMin, Number(s)),
  );
  if (Number.isNaN(t.getTime())) return "";
  return `${MONTHS[t.getUTCMonth()]} ${t.getUTCDate()}, ${t.getUTCFullYear()}`;
}

// The composer's starting item markup. The ISO value goes where machines read it, the
// human date where people do.
export const FEED_STARTER_HTML = `<article class="feed-item">
  {{#image}}<img class="feed-item__img" src="{{image}}" alt="">{{/image}}
  <a class="feed-item__title" href="{{link}}">{{title}}</a>
  {{#pub_date}}<time class="feed-item__date" datetime="{{pub_date}}">{{pub_date_text}}</time>{{/pub_date}}
  <div class="feed-item__summary">{{{description_html}}}</div>
</article>`;

// The HTML escaper is now the shared primitive (lib/html-escape, extracted under
// Rule of Three — PQ-4). Re-exported here so existing importers of
// feed-template.escapeHtml (render-page's feed emitter) keep working unchanged while
// there is ONE definition. The author-loop path uses it internally via renderItem.
export { escapeHtml } from "./html-escape";
import { escapeHtml } from "./html-escape";

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Exported for the FEEDS-02b per-feed composer's live preview: render ONE item with the
// author's template, exactly as the public loop does (same escaping rules), so the editor
// preview cannot drift from the rendered page.
export function renderItem(inner: string, item: FeedItemView): string {
  const values: Record<string, string | null> = {
    ...item,
    pub_date_text: formatFeedDate(item.pub_date),
  };
  const keys = [...FIELD_KEYS, "pub_date_text"];
  let out = inner;
  // Per-field conditional sections FIRST (logicless, Mustache subset): a template can
  // show a part only when the field is present — `{{#image}}<img src="{{image}}">{{/image}}`
  // renders the <img> only if the item actually has an image (so a feed item without one
  // doesn't emit a broken image), and `{{^image}}…{{/image}}` renders only when it's
  // absent. Same family as the feed-level sections in expandFeeds — still no expressions,
  // so it cannot become an injection surface. (Nested same-field sections aren't supported,
  // the documented v1 limit.)
  for (const key of keys) {
    const present = values[key] != null && String(values[key]).trim() !== "";
    const k = escapeRegex(key);
    const sectionRe = new RegExp(`\\{\\{#${k}\\}\\}([\\s\\S]*?)\\{\\{/${k}\\}\\}`, "g");
    out = out.replace(sectionRe, (_m, body: string) => (present ? body : ""));
    const invertedRe = new RegExp(`\\{\\{\\^${k}\\}\\}([\\s\\S]*?)\\{\\{/${k}\\}\\}`, "g");
    out = out.replace(invertedRe, (_m, body: string) => (present ? "" : body));
  }
  // Field substitution. Triple-brace (raw) FIRST so the double-brace pass doesn't eat the
  // inner braces. Raw is only meaningful/safe for the pre-sanitized description_html.
  for (const key of keys) {
    const value = values[key];
    const raw = value == null ? "" : String(value);
    out = out.split(`{{{${key}}}}`).join(raw);
    out = out.split(`{{${key}}}`).join(escapeHtml(raw));
  }
  return out;
}

/**
 * Render one open RECORD (a static/custom feed's item) against an author template.
 *
 * Same logicless Mustache subset as `renderItem`, but keyed on the record's OWN fields
 * (a custom feed has arbitrary keys, not the fixed RSS set) and with NO raw path: every
 * value is HTML-escaped (`{{field}}`), because a custom record's values are untrusted
 * author/import data — there is no server-sanitized html field here (that's the reviews
 * escape-by-kind story). So a custom feed can never widen the trust boundary.
 *
 * Supports the same per-field sections as renderItem: `{{#field}}…{{/field}}` (shown when
 * the field is present + non-empty) and `{{^field}}…{{/field}}` (shown when absent).
 */
export function renderRecord(inner: string, record: Record<string, unknown>): string {
  // Driven by the TEMPLATE's tokens, not by the record's keys.
  //
  // Keying on `Object.keys(record)` — which this did until 2026-08-10 — cannot resolve a
  // token for a field THIS record does not carry, and open records are heterogeneous by
  // definition: the Providers module attaches `image_url` only to providers that have a
  // portrait. So a provider without one rendered the template SOURCE onto the public page,
  // `{{#image_url}}<img src="{{image_url}}">{{/image_url}}` and all, for a visitor to read.
  //
  // The inverted section made it worse than a cosmetic leak. `{{^image_url}}` exists to
  // handle exactly "this item has no image", and it was unreachable in precisely that case:
  // the field's absence was what stopped its own fallback from firing. The docstring above
  // has always promised "shown when absent"; only now is that true.
  //
  // Resolving from the template also means an author's typo (`{{titel}}`) renders as
  // nothing rather than as braces on the page — a missing field is falsy and empty, which
  // is the Mustache contract and the honest one (PQ-5).
  const isPresent = (key: string): boolean => {
    const raw = record[key];
    return raw != null && String(raw).trim() !== "";
  };
  const valueOf = (key: string): string => {
    const raw = record[key];
    return raw == null ? "" : String(raw);
  };

  let out = inner;
  // Sections first, so `{{#field}}`/`{{^field}}`/`{{/field}}` are consumed before the
  // variable pass (which would otherwise read `#field` as a field name).
  out = out.replace(
    /\{\{#([^{}\s#^/]+)\}\}([\s\S]*?)\{\{\/\1\}\}/g,
    (_m, key: string, body: string) => (isPresent(key) ? body : ""),
  );
  out = out.replace(
    /\{\{\^([^{}\s#^/]+)\}\}([\s\S]*?)\{\{\/\1\}\}/g,
    (_m, key: string, body: string) => (isPresent(key) ? "" : body),
  );
  // Triple-brace is NOT a raw path for records — it resolves to the same escaped value as
  // the double. Matched explicitly so `{{{x}}}` cannot survive as literal braces either.
  out = out.replace(/\{\{\{([^{}\s#^/]+)\}\}\}/g, (_m, key: string) => escapeHtml(valueOf(key)));
  out = out.replace(/\{\{([^{}\s#^/]+)\}\}/g, (_m, key: string) => escapeHtml(valueOf(key)));
  return out;
}

// NOTE: the old `renderInlineEmbed` (the MediaBlock.embed_url generic iframe) is retired —
// ADR-0035 / BLOCKS-12. A single video is now the dedicated VideoBlock, rendered as a
// click-to-load privacy facade (video-render.ts), and MediaBlock is feed-only again. There
// is no generic arbitrary-https-iframe author path anymore (none ever shipped — no editor).

/**
 * Expand all feed loops in `html` against the supplied feed data.
 *
 * `feeds` maps a binding name to its fetched data. For each name:
 *   - `{{#feed.NAME}}…{{/feed.NAME}}` repeats its body once per item.
 *   - `{{^feed.NAME}}…{{/feed.NAME}}` renders its body once iff there are no items
 *     (the honest empty/error state — `error` and `empty` both yield 0 items).
 *
 * Nested feed loops are not supported (a section body should not contain another
 * feed section); this is the documented v1 limitation.
 */
export function expandFeeds(html: string, feeds: Record<string, FeedDataView>): string {
  let out = html;
  for (const [name, data] of Object.entries(feeds)) {
    const n = escapeRegex(name);
    const sectionRe = new RegExp(`\\{\\{#feed\\.${n}\\}\\}([\\s\\S]*?)\\{\\{/feed\\.${n}\\}\\}`, "g");
    out = out.replace(sectionRe, (_m, inner: string) =>
      data.items.map((it) => renderItem(inner, it)).join(""),
    );
    const invertedRe = new RegExp(`\\{\\{\\^feed\\.${n}\\}\\}([\\s\\S]*?)\\{\\{/feed\\.${n}\\}\\}`, "g");
    out = out.replace(invertedRe, (_m, inner: string) => (data.items.length === 0 ? inner : ""));
  }
  return out;
}
