import { describe, expect, it } from "vitest";

import {
  formatReviewDate,
  renderReviewCard,
  renderReviewForm,
  renderReviewsBlock,
  reviewNode,
  reviewExcerpt,
  TRUNCATE_CHARS,
} from "./feed-reviews";

const REVIEW = {
  author_name: "Ada Lovelace",
  rating: 4,
  text: "Exceptional service.",
  published_at: "2026-03-11T00:00:00Z",
  image_url: "https://cdn.example/a.jpg",
  source_url: "https://maps.example/u/1",
};

describe("renderReviewCard", () => {
  it("renders 4 gold + 1 grey star for a 4-rating", () => {
    const html = renderReviewCard(REVIEW, "test-review");
    expect((html.match(/tlr-star-on/g) ?? []).length).toBe(4);
    expect((html.match(/tlr-star-off/g) ?? []).length).toBe(1);
  });

  it("escapes the review text — markup renders inert (03c.7)", () => {
    const html = renderReviewCard(
      { ...REVIEW, text: "<script>alert(1)</script>hi" },
      "test-review",
    );
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("uses image_url as the avatar when present", () => {
    const html = renderReviewCard(REVIEW, "test-review");
    expect(html).toContain('src="https://cdn.example/a.jpg"');
    expect(html).not.toContain("tlr-review-initials");
  });

  it("falls back to initials when there is no image", () => {
    const html = renderReviewCard({ ...REVIEW, image_url: "" }, "test-review");
    expect(html).toContain("tlr-review-initials");
    expect(html).toContain(">AL<"); // Ada Lovelace → AL
  });

  it("omits the image (→ initials) when image_url is an unsafe scheme", () => {
    const html = renderReviewCard(
      { ...REVIEW, image_url: "javascript:alert(1)" },
      "test-review",
    );
    expect(html).not.toContain("javascript:");
    expect(html).toContain("tlr-review-initials");
  });

  it("renders a 'Source' link when source_url is safe, nothing when unsafe/absent", () => {
    expect(renderReviewCard(REVIEW, "test-review")).toContain(
      '<a class="tlr-review-source" href="https://maps.example/u/1"',
    );
    expect(renderReviewCard(REVIEW, "test-review")).toMatch(
      /tlr-review-source[^>]*>Source</,
    );
    expect(
      renderReviewCard(
        { ...REVIEW, source_url: "javascript:x" },
        "test-review",
      ),
    ).not.toContain("tlr-review-source");
    expect(
      renderReviewCard({ ...REVIEW, source_url: "" }, "test-review"),
    ).not.toContain("tlr-review-source");
  });
});

describe("renderReviewCard — truncation", () => {
  const LONG_TEXT = "A".repeat(300);

  it("short reviews get no 'more' trigger and no panel mount", () => {
    const html = renderReviewCard(REVIEW, "test-review");
    expect(html).not.toContain("tlr-review-more");
    expect(html).not.toContain("data-tlr-primitive");
  });

  it("long reviews get a 'more' trigger whose data-tlr-opens matches the panel's data-tlr-id", () => {
    const html = renderReviewCard(
      { ...REVIEW, text: LONG_TEXT },
      "test-review",
    );
    expect(html).toContain('data-tlr-opens="test-review"');
    expect(html).toContain('data-tlr-primitive="side-panel"');
    expect(html).toContain('data-tlr-id="test-review"');
    // the panel carries the FULL text — this is the entire point of "more"
    expect(html).toContain(LONG_TEXT);
  });

  it("escapes the author name inside the JSON data-tlr-props attribute (03c.7's own guarantee, extended)", () => {
    const html = renderReviewCard(
      {
        ...REVIEW,
        author_name: `"><script>alert(1)</script>`,
        text: LONG_TEXT,
      },
      "test-review",
    );
    expect(html).not.toContain("<script>");
    // the attribute is still well-formed JSON once HTML-unescaped
    const m = html.match(/data-tlr-props="([^"]*)"/);
    expect(m).not.toBeNull();
    const decoded = m![1]
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&");
    expect(() => JSON.parse(decoded)).not.toThrow();
  });
});

describe("reviewExcerpt — the workbench cell (BACKLOG-0187 AC-.1)", () => {
  it("a review at or under the card's threshold is whole, with no cut", () => {
    const short = "x".repeat(TRUNCATE_CHARS);
    expect(reviewExcerpt(short)).toEqual({ text: short, truncated: false });
  });

  it("a longer review is cut at the SAME constant the public card keys on, on a word boundary", () => {
    const words = Array.from({ length: 80 }, (_, i) => `word${i}`).join(" ");
    expect(words.length).toBeGreaterThan(TRUNCATE_CHARS);
    const { text, truncated } = reviewExcerpt(words);
    expect(truncated).toBe(true);
    expect(text.endsWith("…")).toBe(true);
    const body = text.slice(0, -1);
    expect(body.length).toBeLessThanOrEqual(TRUNCATE_CHARS);
    // Ends on a whole word: what precedes the ellipsis is a word the source contains.
    expect(words.startsWith(body)).toBe(true);
    expect(words.charAt(body.length)).toBe(" ");
  });

  it("agrees with the card about which reviews get a more link", () => {
    const long = "y".repeat(TRUNCATE_CHARS + 1);
    expect(reviewExcerpt(long).truncated).toBe(true);
    expect(renderReviewCard({ author_name: "A", rating: 5, text: long }, "id-1")).toContain("tlr-review-more");
    expect(renderReviewCard({ author_name: "A", rating: 5, text: "z".repeat(TRUNCATE_CHARS) }, "id-2")).not.toContain("tlr-review-more");
  });
});

describe("renderReviewsBlock", () => {
  it("caps the gallery to the count window", () => {
    const items = [
      REVIEW,
      { ...REVIEW, author_name: "Bo" },
      { ...REVIEW, author_name: "Cy" },
    ];
    const html = renderReviewsBlock("reviews", items, 2);
    expect((html.match(/tlr-review-card/g) ?? []).length).toBe(2);
  });

  it("shows an honest empty state with no reviews", () => {
    expect(renderReviewsBlock("reviews", [], 5)).toContain("tlr-feed-empty");
  });

  it("ECOM-PDP-01 — carries an id only when the page gives it one", () => {
    const items = [
      { author_name: "A", rating: 5, text: "Good", published_at: "2026-01-01" },
    ];
    expect(renderReviewsBlock("reviews", items, 2, null, "reviews")).toContain(
      '<section class="tlr-reviews" id="reviews" data-feed="reviews">',
    );
    expect(renderReviewsBlock("reviews", items, 2)).toContain(
      '<section class="tlr-reviews" data-feed="reviews">',
    );
    // The id is escaped like every other attribute — the page decides the value, not the author.
    expect(
      renderReviewsBlock("reviews", items, 2, null, 'x"><b'),
    ).not.toContain('id="x"><b');
  });
});

// BACKLOG-0217 — `reviewJsonLd` (the standalone node) is gone; `reviewNode` is the one shape,
// nested under Product.review[] on a review target. Its fields are pinned here.
describe("reviewNode", () => {
  it("a schema.org Review with author, rating (bestRating 5), body, datePublished — no @context", () => {
    const node = reviewNode(REVIEW)!;
    expect(node["@type"]).toBe("Review");
    expect(node["@context"]).toBeUndefined();
    expect(node.author).toEqual({ "@type": "Person", name: "Ada Lovelace" });
    expect(node.reviewRating).toMatchObject({ ratingValue: 4, bestRating: 5 });
    expect(node.reviewBody).toBe("Exceptional service.");
    expect(node.datePublished).toBe("2026-03-11T00:00:00Z");
  });

  it("returns null for an incomplete review (no author / text / rating)", () => {
    expect(reviewNode({ ...REVIEW, author_name: "" })).toBeNull();
    expect(reviewNode({ ...REVIEW, text: "" })).toBeNull();
    expect(reviewNode({ ...REVIEW, rating: 0 })).toBeNull();
  });
});

// ── ECOM-REV-01 · the header link and the form ─────────────────────────────────────────
describe("ECOM-REV-01 renderReviewsBlock(addReview) + renderReviewForm", () => {
  const items = [
    { author_name: "Lil", rating: 5, text: "Good", published_at: "2026-01-01T00:00:00Z" },
  ];

  it("without addReview the markup is exactly what it was (a non-product page is untouched)", () => {
    const plain = renderReviewsBlock("r", items, 5, "What women say", "reviews");
    const explicit = renderReviewsBlock("r", items, 5, "What women say", "reviews", false);
    expect(explicit).toBe(plain);
    expect(plain).not.toContain("tlr-reviews-head");
    expect(plain).toContain('<h2 class="tlr-gallery-title">What women say</h2>');
  });

  it("with addReview the title and the link share one header row; the link opens the form mount", () => {
    const html = renderReviewsBlock("r", items, 5, "What women say", "reviews", true);
    expect(html).toContain(
      '<div class="tlr-reviews-head"><h2 class="tlr-gallery-title">What women say</h2>' +
        '<a class="tlr-reviews-add" href="#review-form" data-tlr-opens="review-form">Add your review</a></div>',
    );
    // A feed with no title still gets the row, so the link has a place to sit.
    expect(renderReviewsBlock("r", items, 5, null, "reviews", true)).toContain(
      '<div class="tlr-reviews-head"><a class="tlr-reviews-add"',
    );
  });

  it("the form: the mount, both hidden fields, five required radios, the 600 cap, the honeypot", () => {
    const html = renderReviewForm("p-1", "reviews-rockstar-woman");
    expect(html.startsWith('<div data-tlr-primitive="side-panel" data-tlr-id="review-form"')).toBe(true);
    expect(html).toContain('data-tlr-props=\'{&quot;title&quot;:&quot;Add your review&quot;}\'');
    expect(html).toContain('<form class="tlr-review-form" method="post" action="/api/feeds/reviews" data-tlr-review-form>');
    expect(html).toContain('name="page_id" value="p-1"');
    expect(html).toContain('name="feed_name" value="reviews-rockstar-woman"');
    expect(html).toContain('name="author_name" required maxlength="80" autocomplete="name"');
    for (const n of [1, 2, 3, 4, 5]) {
      expect(html).toContain(`type="radio" name="rating" value="${n}" required`);
      expect(html).toContain(`<span class="tlr-review-form-sr">${n} star${n === 1 ? "" : "s"}</span>`);
    }
    // No id/for anywhere: the mount enhancer keeps two copies of this form in the DOM and a
    // `for` would resolve to the hidden one's id. Every control sits inside its label.
    expect(html).not.toMatch(/ id="/);
    expect(html).not.toMatch(/ for="/);
    expect(html).toContain('name="text" required minlength="10" maxlength="600"');
    expect(html).toContain('<span data-tlr-review-count>0</span> / 600');
    expect(html).toContain('name="website" tabindex="-1" autocomplete="off"');
    expect(html).toContain('<button class="tlr-review-form-submit" type="submit">Send review</button>');
  });

  it("the form escapes its inputs (page id / feed name are attribute values)", () => {
    const html = renderReviewForm('x" onmouseover="1', "r");
    expect(html).not.toContain('value="x" onmouseover');
    expect(html).toContain('value="x&quot; onmouseover=&quot;1"');
  });

  it("sent=true renders the thank-you in the mount and no form", () => {
    const html = renderReviewForm("p-1", "r", true);
    expect(html).toContain('<p class="tlr-review-form-sent" role="status">Thanks — your review is waiting to be read.</p>');
    expect(html).not.toContain("<form");
  });
});

// ── the card's date (John, 2026-09-18: "save and display datestamps for reviews") ────────
describe("review card date", () => {
  it("formats an ISO instant as a date only, from wall-clock parts (no zone shift, no locale)", () => {
    expect(formatReviewDate("2026-09-18T13:35:58.831116Z")).toBe("Sep 18, 2026");
    expect(formatReviewDate("2026-06-14T16:06:35Z")).toBe("Jun 14, 2026");
    expect(formatReviewDate("2025-12-31T23:59:00-05:00")).toBe("Dec 31, 2025"); // the day as written
    expect(formatReviewDate("")).toBe("");
    expect(formatReviewDate("yesterday")).toBe("");
    expect(formatReviewDate("2026-13-01T00:00:00Z")).toBe("");
  });

  it("the card foot carries the date as a <time> beside the author; no date → no element, never 'Invalid Date'", () => {
    const html = renderReviewCard({ ...REVIEW, published_at: "2026-09-18T13:35:58Z" }, "r-1");
    expect(html).toContain(
      '<span class="tlr-review-author">Ada Lovelace</span>' +
        '<time class="tlr-review-date" datetime="2026-09-18T13:35:58Z">Sep 18, 2026</time>',
    );
    const none = renderReviewCard({ ...REVIEW, published_at: "" }, "r-2");
    expect(none).not.toContain("tlr-review-date");
    expect(none).not.toContain("Invalid Date");
  });
});

