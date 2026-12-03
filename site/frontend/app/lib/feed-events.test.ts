import { describe, expect, it } from "vitest";

import {
  eventJsonLd,
  formatEventDate,
  renderEventCard,
  renderEventsBlock,
} from "./feed-events";

function ev(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    title: "Single Day Psychedelic Retreat",
    start_date: "2026-08-22T12:00:00-0400",
    end_date: "2026-08-22T18:00:00-0400",
    venue: "Neurodivergent Empowerment Institute",
    address: "2232 2nd Ave S, St. Petersburg, FL 33712",
    is_virtual: false,
    description_text: "A facilitated one-day retreat.",
    image: "/api/media/art-1234.png",
    event_url: "https://events.humanitix.com/single-day",
    tickets_url: "https://events.humanitix.com/single-day/tickets",
    availability: "InStock",
    sales_end_at: "2026-08-22T22:00:00.000Z",
    ...over,
  };
}

function parsed(json: string | null) {
  expect(json).not.toBeNull();
  return JSON.parse(json as string) as Record<string, any>;
}

describe("formatEventDate", () => {
  it("renders the venue's wall time, NOT the runner's local time", () => {
    // The whole point of reading the string lexically. This assertion fails the moment
    // someone 'improves' it into `new Date(...)`, which is why it names the hour.
    expect(formatEventDate("2026-08-22T12:00:00-0400", "2026-08-22T18:00:00-0400")).toContain(
      "12 PM",
    );
    // Same instant, expressed in a different offset, is a DIFFERENT wall time — and the
    // wall time is what a visitor turns up at.
    expect(formatEventDate("2026-08-22T16:00:00+0000", "")).toContain("4 PM");
  });

  it("shows a span without times for a multi-day event", () => {
    const out = formatEventDate("2026-09-04T12:00:00-0400", "2026-09-06T14:00:00-0400");
    expect(out).toContain("Sep 4");
    expect(out).toContain("Sep 6");
    expect(out).not.toContain("PM");
  });

  it("returns empty for an unparseable date rather than inventing one", () => {
    expect(formatEventDate("not-a-date", "")).toBe("");
  });

  it("gets the weekday right regardless of the runner's zone", () => {
    expect(formatEventDate("2026-08-22T12:00:00-0400", "")).toContain("Sat");
  });

  it("prints minutes only when there are any", () => {
    expect(formatEventDate("2026-08-22T12:30:00-0400", "")).toContain("12:30 PM");
    expect(formatEventDate("2026-08-22T00:00:00-0400", "")).toContain("12 AM");
  });
});

describe("eventJsonLd", () => {
  it("emits an ordered ItemList of Event", () => {
    const doc = parsed(eventJsonLd([ev(), ev({ title: "Second" })]));
    expect(doc["@type"]).toBe("ItemList");
    expect(doc.itemListElement).toHaveLength(2);
    expect(doc.itemListElement[0].position).toBe(1);
    expect(doc.itemListElement[1].position).toBe(2);
    expect(doc.itemListElement[0].item["@type"]).toBe("Event");
  });

  it("returns null rather than an empty list when there is nothing to describe", () => {
    expect(eventJsonLd([])).toBeNull();
  });

  it("drops a record with no name or no start, and keeps the rest", () => {
    expect(eventJsonLd([ev({ title: "" })])).toBeNull();
    expect(eventJsonLd([ev({ start_date: "" })])).toBeNull();
    // Both directions: a good record beside a bad one still yields exactly one node.
    const doc = parsed(eventJsonLd([ev({ title: "" }), ev()]));
    expect(doc.itemListElement).toHaveLength(1);
  });

  it("maps a physical event to Place and a virtual one to VirtualLocation", () => {
    const place = parsed(eventJsonLd([ev()])).itemListElement[0].item.location;
    expect(place["@type"]).toBe("Place");
    expect(place.name).toContain("Neurodivergent");

    const virtual = parsed(eventJsonLd([ev({ is_virtual: true })])).itemListElement[0].item
      .location;
    expect(virtual["@type"]).toBe("VirtualLocation");
    expect(virtual.url).toBe("https://events.humanitix.com/single-day");
  });

  it("omits location entirely when there is neither venue nor address", () => {
    const item = parsed(eventJsonLd([ev({ venue: "", address: "" })])).itemListElement[0].item;
    expect(item.location).toBeUndefined();
  });

  it("maps only recognised availability values", () => {
    const ok = parsed(eventJsonLd([ev()])).itemListElement[0].item.offers;
    expect(ok.availability).toBe("https://schema.org/InStock");
    // An unrecognised string must NOT become a schema.org URL.
    const junk = parsed(eventJsonLd([ev({ availability: "MaybeLater" })])).itemListElement[0]
      .item.offers;
    expect(junk.availability).toBeUndefined();
    expect(junk.url).toBe("https://events.humanitix.com/single-day/tickets");
  });

  it("never asserts a price or an eventStatus we cannot observe", () => {
    const json = eventJsonLd([ev({ price: "199", event_status: "EventScheduled" })]) as string;
    expect(json).not.toContain("price");
    expect(json).not.toContain("eventStatus");
  });

  it("refuses an unsafe url instead of emitting it", () => {
    const item = parsed(
      eventJsonLd([ev({ event_url: "javascript:alert(1)", tickets_url: "", image: "" })]),
    ).itemListElement[0].item;
    expect(item.url).toBeUndefined();
    expect(item.image).toBeUndefined();
  });

  it("escapes < so feed text cannot break out of the script element", () => {
    const json = eventJsonLd([ev({ title: "Retreat </script><script>alert(1)" })]) as string;
    expect(json).not.toContain("</script>");
    expect(json).toContain("\\u003c");
  });
});

describe("renderEventCard", () => {
  it("escapes untrusted values", () => {
    const html = renderEventCard(ev({ title: "<img src=x onerror=alert(1)>" }));
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img");
  });

  it("names the event in the ticket link for a screen reader", () => {
    const html = renderEventCard(ev());
    expect(html).toContain("tlr-event-cta-context");
    expect(html).toContain("for Single Day Psychedelic Retreat");
  });

  it("omits the artwork and the CTA rather than rendering empty ones", () => {
    const html = renderEventCard(ev({ image: "", tickets_url: "", event_url: "" }));
    expect(html).not.toContain("tlr-event-image");
    expect(html).not.toContain("tlr-event-cta");
  });

  it("falls back to the event page when there is no tickets link", () => {
    const html = renderEventCard(ev({ tickets_url: "" }));
    expect(html).toContain('href="https://events.humanitix.com/single-day"');
  });

  // BACKLOG-0082 — the card asked for the original and got 1.0 MB into a 414px box.
  const OURS =
    "/api/media/single-day-psychedelic-retreat-with-cacao-ceremony-opener-4x-8cc1eea4-ec23-4bf1-b967-ee3f62cd6396.png";

  it("asks for ONE rendition when the artwork is ours — the card is a fixed box", () => {
    // The id was never missing — routers/media.py resolves a row by the trailing 36 chars of
    // the stem, so the URL already in the markup carries everything a rendition needs.
    //
    // REWRITTEN 2026-08-13, and the old assertions are not simply relaxed. This used to
    // require a 400/600/900 srcset plus a `sizes` hint, which was correct while the rail was
    // fluid (`min(88%, 26rem)`). The slot is now a fixed 440px, so there is nothing for the
    // browser to choose between and a srcset is three files generated for one box.
    const html = renderEventCard(ev({ image: OURS }));
    expect(html).toContain('src="/api/media/8cc1eea4-ec23-4bf1-b967-ee3f62cd6396?w=440"');
    // A DPR srcset — the only two sizes a fixed box can need — and NO `sizes`, because
    // nothing is left to estimate.
    expect(html).toContain("?w=440 1x");
    expect(html).toContain("?w=880 2x");
    expect(html).not.toContain("sizes=");
    // 440 and 880 must both be in ALLOWED_VARIANT_WIDTHS (core/images.py). A width outside
    // that tuple does not error — the serve route returns the ORIGINAL, which is
    // BACKLOG-0070/0082 wearing a query string. Pinned so a "tidy up the number" edit on
    // either side of the stack fails here first.
    expect(html).toMatch(/\?w=(300|400|440|600|880|900|1600)[" ]/);
  });

  it("carries no `sizes` hint — a fixed slot has nothing to estimate", () => {
    // The width-descriptor srcset + `sizes` pair is what this replaced. `sizes` exists to
    // tell the browser how wide the box WILL be; when the CSS fixes it, a hint can only be
    // wrong (pillar-slot.ts:77-95 is the recorded regression of exactly that).
    const html = renderEventCard(ev({ image: OURS }));
    expect(html).not.toContain("sizes=");
    expect(html).not.toMatch(/\d+w[,"]/);
  });

  it("declares intrinsic width/height so a rail of cards cannot reflow as bytes land", () => {
    // 4:3, matching the `aspect-ratio` the CSS crops to. Without these the browser cannot
    // reserve the box before the image arrives and every card shifts on load (CLS).
    const html = renderEventCard(ev({ image: OURS }));
    expect(html).toContain('width="440"');
    expect(html).toContain('height="330"');
  });

  it("NEVER sends ar= — the aspect this card wants is not one the server crops", () => {
    // CROP_ASPECTS is {4x5, 3x2}. There is no 4x3, and a crop outside the allowlist silently
    // returns an UNCROPPED original — this ticket's own defect wearing a query string. The
    // CSS does the 4:3 with object-fit: cover.
    const html = renderEventCard(ev({ image: OURS }));
    expect(html).not.toContain("ar=");
  });

  it("leaves a third party's artwork exactly as it was", () => {
    // A static feed's records are author-supplied and the image may be an external listing's
    // artwork — no rendition to ask for, and its bytes are not ours to size. ADR-0083's
    // distinction, reached from the other side.
    const html = renderEventCard(ev({ image: "https://cdn.example.com/poster.jpg" }));
    expect(html).toContain('src="https://cdn.example.com/poster.jpg"');
    expect(html).not.toContain("srcset=");
  });

  it("does not treat a media-shaped path with a junk tail as ours", () => {
    // The extracted id reaches a URL on the page. An unvalidated media id is a known sink in
    // this tree, so a non-uuid tail falls back to rendering the author's URL untouched —
    // the image still appears, it is simply not optimised.
    const html = renderEventCard(ev({ image: "/api/media/not-a-uuid.png" }));
    expect(html).toContain('src="/api/media/not-a-uuid.png"');
    expect(html).not.toContain("srcset=");
  });
});

describe("renderEventsBlock", () => {
  it("says nothing is on rather than rendering an empty rail", () => {
    const html = renderEventsBlock("retreats", []);
    expect(html).toContain("No upcoming events right now.");
  });

  it("honours the count window", () => {
    const html = renderEventsBlock("retreats", [ev(), ev({ title: "Second" }), ev()], 2);
    expect(html.match(/tlr-event-card/g)).toHaveLength(2);
  });

  it("renders the feed's own title as the heading, and none when absent", () => {
    expect(renderEventsBlock("retreats", [ev()], null, "Upcoming Retreats")).toContain(
      "Upcoming Retreats",
    );
    expect(renderEventsBlock("retreats", [ev()], null, null)).not.toContain("tlr-gallery-title");
  });
});

// ── Off-site click-out (John, 2026-08-13) ────────────────────────────────────────────────
// The Tickets link goes to a ticketing host, so it opens in a new tab and carries the fixed
// rel literals. `noopener` is the load-bearing one: without it the opened page holds a live
// `window.opener` back to this tab and can navigate it — reverse tabnabbing, invisible to
// the visitor. The old markup had `rel="noopener"` and NO target, which is the harmless half.
describe("renderEventCard — the Tickets click-out", () => {
  const OURS_EV = {
    title: "Cacao Ceremony",
    start_date: "2026-09-01",
    tickets_url: "https://tickets.example.com/e/1",
  };

  it("opens an off-site ticket link in a new tab with noopener noreferrer", () => {
    const html = renderEventCard(OURS_EV);
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it("keeps a SITE-RELATIVE destination in the same tab", () => {
    // safeHref admits '/…' as well as https, and the fallback destination is event_url — so
    // "it is always absolute" is an assumption, not a guarantee. An internal link that stole
    // the visitor's tab would be a defect.
    const html = renderEventCard({ ...OURS_EV, tickets_url: "", event_url: "/events/cacao" });
    expect(html).toContain('href="/events/cacao"');
    expect(html).not.toContain('target="_blank"');
  });
});
