import { describe, expect, it } from "vitest";

import {
  FEED_STARTER_HTML,
  expandFeeds,
  renderItem,
  renderRecord,
  type FeedDataView,
  type FeedItemView,
} from "./feed-template";

function item(over: Partial<FeedItemView> = {}): FeedItemView {
  return {
    title: "T",
    link: "https://e.com/x",
    guid: "g",
    description_html: "<p>ok</p>",
    description_text: "ok",
    pub_date: "2026-04-20T09:00:00+00:00",
    image: null,
    video: null,
    ...over,
  };
}

function feed(items: FeedItemView[], status: FeedDataView["status"] = "ok"): FeedDataView {
  return { name: "news", status, items, fetched_at: null };
}

describe("renderItem — per-field conditional sections (image support, FEEDS-02)", () => {
  const tpl = `{{#image}}<img src="{{image}}">{{/image}}{{^image}}<span>no image</span>{{/image}}<a>{{title}}</a>`;

  it("renders the {{#image}} body (with the src) when the item HAS an image", () => {
    const out = renderItem(tpl, item({ image: "https://cdn.example/p.jpg", title: "Hi" }));
    expect(out).toBe(`<img src="https://cdn.example/p.jpg"><a>Hi</a>`);
  });

  it("renders the {{^image}} body and NO <img> when the item has no image", () => {
    const out = renderItem(tpl, item({ image: null, title: "Hi" }));
    expect(out).toBe(`<span>no image</span><a>Hi</a>`);
  });

  it("treats a blank/whitespace field as absent", () => {
    expect(renderItem(`{{#image}}X{{/image}}`, item({ image: "   " }))).toBe("");
  });

  it("still escapes double-brace values and emits triple-brace description_html raw", () => {
    const out = renderItem(`{{title}}|{{{description_html}}}`, item({ title: "<b>", description_html: "<p>ok</p>" }));
    expect(out).toBe(`&lt;b&gt;|<p>ok</p>`);
  });
});

describe("renderItem — {{pub_date_text}}, the date a visitor reads (BACKLOG-0315)", () => {
  const iso = "2026-07-23T13:14:14Z";

  it("renders the house form: month name, day, year", () => {
    expect(renderItem("{{pub_date_text}}", item({ pub_date: iso }))).toBe("July 23, 2026");
  });

  // The date is the UTC date, so the server's render and the browser's cannot disagree.
  it("is the UTC date whatever offset the feed wrote it in", () => {
    expect(renderItem("{{pub_date_text}}", item({ pub_date: "2026-07-23T23:30:00-05:00" }))).toBe(
      "July 24, 2026",
    );
    expect(renderItem("{{pub_date_text}}", item({ pub_date: "2026-01-01T00:30:00+01:00" }))).toBe(
      "December 31, 2025",
    );
    expect(renderItem("{{pub_date_text}}", item({ pub_date: "2026-04-20T09:00:00.123456+00:00" }))).toBe(
      "April 20, 2026",
    );
  });

  it("leaves {{pub_date}} the unchanged ISO string, byte for byte", () => {
    const tpl = `{{#pub_date}}<time class="feed-item__date">{{pub_date}}</time>{{/pub_date}}`;
    expect(renderItem(tpl, item({ pub_date: iso }))).toBe(
      `<time class="feed-item__date">2026-07-23T13:14:14Z</time>`,
    );
  });

  it("renders nothing, and hides its section, for a null or unparseable date", () => {
    for (const pub_date of [null, "", "not a date", "2026-13-45T00:00:00Z"]) {
      const it_ = item({ pub_date });
      expect(renderItem("[{{pub_date_text}}]", it_)).toBe("[]");
      expect(renderItem("{{#pub_date_text}}<time>{{pub_date_text}}</time>{{/pub_date_text}}", it_)).toBe("");
      expect(renderItem("{{^pub_date_text}}undated{{/pub_date_text}}", it_)).toBe("undated");
    }
  });

  it("the starter puts the ISO value in datetime and the human date in the text", () => {
    const out = renderItem(FEED_STARTER_HTML, item({ pub_date: iso }));
    expect(out).toContain(`<time class="feed-item__date" datetime="${iso}">July 23, 2026</time>`);
    expect(out.replace(/datetime="[^"]*"/g, "")).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
  });
});

describe("expandFeeds", () => {
  it("repeats the section body once per item with field substitution", () => {
    const html = "<ul>{{#feed.news}}<li>{{title}}</li>{{/feed.news}}</ul>";
    const out = expandFeeds(html, { news: feed([item({ title: "A" }), item({ title: "B" })]) });
    expect(out).toBe("<ul><li>A</li><li>B</li></ul>");
  });

  it("HTML-escapes {{field}} values (XSS-safe by default)", () => {
    const html = "{{#feed.news}}<a>{{title}}</a>{{/feed.news}}";
    const out = expandFeeds(html, { news: feed([item({ title: '<img src=x onerror="evil()">' })]) });
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;img");
  });

  it("emits {{{description_html}}} raw (it is server-sanitized upstream)", () => {
    const html = "{{#feed.news}}{{{description_html}}}{{/feed.news}}";
    const out = expandFeeds(html, { news: feed([item({ description_html: "<p>hi</p>" })]) });
    expect(out).toBe("<p>hi</p>");
  });

  it("renders the inverted section when there are no items (honest empty state)", () => {
    const html =
      "{{#feed.news}}<li>{{title}}</li>{{/feed.news}}{{^feed.news}}<p>None.</p>{{/feed.news}}";
    const out = expandFeeds(html, { news: feed([], "empty") });
    expect(out).toBe("<p>None.</p>");
  });

  it("does NOT render the inverted section when items exist", () => {
    const html = "{{#feed.news}}x{{/feed.news}}{{^feed.news}}<p>None.</p>{{/feed.news}}";
    const out = expandFeeds(html, { news: feed([item()]) });
    expect(out).toBe("x");
  });

  it("treats error/stale-with-no-items the same as empty for the inverted section", () => {
    const html = "{{^feed.news}}<p>Unavailable.</p>{{/feed.news}}";
    const out = expandFeeds(html, { news: feed([], "error") });
    expect(out).toBe("<p>Unavailable.</p>");
  });

  it("substitutes null fields as empty string", () => {
    const html = "{{#feed.news}}[{{image}}]{{/feed.news}}";
    const out = expandFeeds(html, { news: feed([item({ image: null })]) });
    expect(out).toBe("[]");
  });

  it("leaves loops for other (unbound) feed names untouched", () => {
    const html = "{{#feed.events}}{{title}}{{/feed.events}}";
    const out = expandFeeds(html, { news: feed([item()]) });
    expect(out).toBe(html); // events not in the data map → left as-is
  });

  it("only touches loop regions, not surrounding authored html", () => {
    const html = "<h1>News</h1>{{#feed.news}}<li>{{title}}</li>{{/feed.news}}<footer>©</footer>";
    const out = expandFeeds(html, { news: feed([item({ title: "A" })]) });
    expect(out).toBe("<h1>News</h1><li>A</li><footer>©</footer>");
  });
});

// renderRecord had NO tests before 2026-08-10, which is how a visitor-facing template leak
// shipped. Open records are heterogeneous — a field one item carries, the next may not —
// so every case here is about the ABSENT field, not the present one.
describe("renderRecord — open-record (static/module) feeds", () => {
  const withImage = { title: "Walter Bruneau", image_url: "/api/media/walter.webp" };
  const noImage = { title: "Imani Osei" }; // the key is absent entirely, not empty

  it("substitutes a field the record carries", () => {
    expect(renderRecord("<img src={{image_url}}>", withImage)).toBe(
      "<img src=/api/media/walter.webp>",
    );
  });

  it("renders NOTHING for a field the record does not carry — never the raw token", () => {
    // The regression. This used to emit `<img src={{image_url}}>` onto the public page,
    // because the substitution loop only visited keys the record HAD.
    expect(renderRecord("<img src={{image_url}}>", noImage)).toBe("<img src=>");
  });

  it("drops a {{#field}} section when the field is absent", () => {
    expect(renderRecord("{{#image_url}}<img>{{/image_url}}", noImage)).toBe("");
  });

  it("KEEPS a {{^field}} section when the field is absent — the whole point of it", () => {
    // The worst half of the bug: the fallback for "this item has no image" was unreachable
    // in exactly the case it exists for, because the field's absence disabled its handling.
    expect(renderRecord("{{^image_url}}<span>no portrait</span>{{/image_url}}", noImage)).toBe(
      "<span>no portrait</span>",
    );
  });

  it("drops a {{^field}} section when the field IS present", () => {
    expect(renderRecord("{{^image_url}}<span>no portrait</span>{{/image_url}}", withImage)).toBe("");
  });

  it("treats a present-but-empty field as absent", () => {
    const blank = { title: "X", image_url: "   " };
    expect(renderRecord("{{^image_url}}none{{/image_url}}", blank)).toBe("none");
    expect(renderRecord("{{#image_url}}yes{{/image_url}}", blank)).toBe("");
  });

  it("renders an author's typo as empty, not as braces on the page", () => {
    expect(renderRecord("<b>{{titel}}</b>", withImage)).toBe("<b></b>");
  });

  it("escapes every value — a record has no raw path", () => {
    const hostile = { title: '<script>alert(1)</script>' };
    expect(renderRecord("{{title}}", hostile)).toBe(
      "&lt;script&gt;alert(1)&lt;/script&gt;",
    );
  });

  it("escapes triple-brace too — {{{x}}} is not a raw slot for records", () => {
    const hostile = { title: "<b>x</b>" };
    expect(renderRecord("{{{title}}}", hostile)).toBe("&lt;b&gt;x&lt;/b&gt;");
  });

  it("handles the real shape: a mixed feed where only some items have portraits", () => {
    const tpl =
      "{{#image_url}}<img src=\"{{image_url}}\">{{/image_url}}{{^image_url}}<span></span>{{/image_url}}<b>{{title}}</b>";
    expect(renderRecord(tpl, withImage)).toBe(
      '<img src="/api/media/walter.webp"><b>Walter Bruneau</b>',
    );
    expect(renderRecord(tpl, noImage)).toBe("<span></span><b>Imani Osei</b>");
  });
});
