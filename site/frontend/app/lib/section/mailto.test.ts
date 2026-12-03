import { describe, expect, it } from "vitest";

import { safeHrefClient, safeInlineHrefClient } from "./href-client";
import { MSG_MAILTO } from "./mailto";
import { renderInlines, renderSection, safeInlineHref } from "../section-render";
import { renderSmallprint } from "../smallprint-render";
import type { components } from "../api/types.gen";

// BACKLOG-0427 — the client mirror of core/href.py `safe_inline_href` (tests/test_href_inline.py
// holds the same corpus). The Link field and a paste take the prose rule; the renderer emits a
// mailto: as a plain same-tab <a>; every destination field (CTA) still refuses it.

const ACCEPTED = [
  "mailto:create@johnhiemstra.com",
  "mailto:a@b.co",
  "mailto:first.last+tag@mail.example.co.uk",
  "mailto:x_y-z@sub-domain.example.org",
  "mailto:" + "a".repeat(64) + "@example.com",
];

const REFUSED = [
  "mailto:a@b.co?cc=x@y.co",
  "mailto:a@b.co?subject=hi",
  "mailto:a@b.co?",
  "mailto:?to=a@b.co",
  "mailto:a@b.co&bcc=x@y.co",
  "mailto:a@b.co,c@d.co",
  "mailto:a@b.co;c@d.co",
  "mailto:a%0D%0Abcc:x@y.co",
  "mailto:a@b.co%0D%0ABcc:x@y.co",
  "mailto:a@b.co%3Fcc=x@y.co",
  "mailto:a%40b.co",
  "mailto:a @b.co",
  "mailto:a@b.co\r\nBcc:x@y.co",
  "mailto:a@b.co\tx",
  "mailto:a\u0000@b.co",
  "mailto:a\u007f@b.co",
  "MAILTO:a@b.co",
  "Mailto:a@b.co",
  "mailTo:a@b.co",
  "mailto:",
  "mailto:a@b",
  "mailto:a",
  "mailto:@b.co",
  "mailto:a@",
  "mailto:a@@b.co",
  "mailto:a@b@c.co",
  "mailto:.a@b.co",
  "mailto:a.@b.co",
  "mailto:a..b@c.co",
  "mailto:a@-b.co",
  "mailto:a@b-.co",
  "mailto:a@b..co",
  "mailto:a@.b.co",
  "mailto:a@b.c",
  "mailto:a@b.c0",
  "mailto:a@b.co.",
  'mailto:"a"@b.co',
  "mailto:a@[127.0.0.1]",
  "mailto:josé@b.co",
  "mailto:" + "a".repeat(65) + "@example.com",
  "mailto:a@" + "b".repeat(64) + ".co",
  "mailto:a@b." + "c".repeat(64),
  "mailto:a@" + Array(4).fill("b".repeat(63)).join(".") + ".co",
  "mailto://a@b.co",
];

describe("safeInlineHrefClient — one plain mailto: address (0427)", () => {
  it.each(ACCEPTED)("accepts %s", (href) => {
    expect(safeInlineHrefClient(href)).toEqual({ ok: true, value: href });
    expect(safeInlineHrefClient(`  ${href}  `)).toEqual({ ok: true, value: href });
  });

  it.each(REFUSED)("refuses %j with the server's sentence", (href) => {
    expect(safeInlineHrefClient(href)).toEqual({ ok: false, message: MSG_MAILTO });
  });

  it("keeps every other answer safeHrefClient gives", () => {
    for (const v of ["https://x", "/p", "#a", "", "   ", null, "javascript:x", "//evil", "tel:+1"]) {
      expect(safeInlineHrefClient(v)).toEqual(safeHrefClient(v));
    }
  });

  it("leaves safeHrefClient (CTA, source, credit) refusing a mailto:", () => {
    expect(safeHrefClient("mailto:a@b.co").ok).toBe(false);
  });
});

describe("ASCII-only trim, the same verdict as the server (PR review, Low-1)", () => {
  it.each(["\ufeffmailto:a@b.co", "\u0085mailto:a@b.co", "mailto:a@b.co\ufeff"])(
    "refuses %j on both mirrors",
    (edge) => {
      expect(safeInlineHrefClient(edge).ok).toBe(false);
      expect(safeInlineHref(edge)).toBeNull();
    },
  );
});

describe("the render mirror (section-render safeInlineHref)", () => {
  it.each(ACCEPTED)("passes %s", (href) => expect(safeInlineHref(href)).toBe(href));
  it.each(REFUSED)("drops %j", (href) => expect(safeInlineHref(href)).toBeNull());
});

type SectionBlock = components["schemas"]["SectionBlock"];
const MAIL = "mailto:create@johnhiemstra.com";
const run = { type: "text" as const, text: "create@johnhiemstra.com", marks: [], href: MAIL };

describe("a mailto: run renders as a plain link, never a new tab", () => {
  it("in a paragraph and a list item", () => {
    const block: SectionBlock = {
      type: "section",
      keep_narrow: false,
      content: [
        { type: "p", inlines: [{ type: "text", text: "Write to ", marks: [] }, run] },
        { type: "ul", items: [{ type: "li", inlines: [run] }] },
      ],
    };
    const html = renderSection(block);
    const link = `<a class="tlr-prose-link" href="${MAIL}">create@johnhiemstra.com</a>`;
    expect(html).toContain(`<p>Write to ${link}</p>`);
    expect(html).toContain(`<li>${link}</li>`);
    expect(html).not.toContain("target=");
    expect(html).not.toContain("noopener");
  });

  it("in a small print", () => {
    const html = renderSmallprint({ type: "smallprint", inlines: [run] });
    expect(html).toContain(`href="${MAIL}"`);
    expect(html).not.toContain("target=");
  });

  it("a refused mailto: keeps its words and loses the link", () => {
    const html = renderInlines([{ ...run, href: "mailto:a@b.co?bcc=x@y.co" }]);
    expect(html).toBe("create@johnhiemstra.com");
  });

  it("an off-site https:// link still opens a new tab", () => {
    const html = renderInlines([{ ...run, href: "https://example.com" }]);
    expect(html).toContain('target="_blank" rel="noopener noreferrer"');
  });

  it("a CTA (a destination) still renders nothing for a mailto:", () => {
    const html = renderSection({
      type: "section",
      keep_narrow: false,
      content: [{ type: "cta", label: "Mail us", href: MAIL }],
    });
    expect(html).not.toContain("mailto:");
  });
});
