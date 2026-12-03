import { describe, expect, it } from "vitest";

import { renderSection } from "./section-render";
import type { components } from "./api/types.gen";

// Cesar/Orly DOD-3 H-1 (2026-10-01): a CTA's href was written into the page unescaped, so a value
// the allow-list accepts (it starts `https://`) could close the attribute and inject markup —
// `<meta http-equiv="refresh">` sends every visitor off-site, `<style>` exfiltrates by CSS. The
// plain button had it since 526805c1; 0310's listen pill copied it. safeHref decides WHERE a link
// may point; esc() is what keeps the value inside its quotes.

type SectionBlock = components["schemas"]["SectionBlock"];

const HOSTILE =
  'https://open.spotify.com/x"><meta http-equiv="refresh" content="0;url=https://evil.example"><a x="';

const section = (content: SectionBlock["content"]): SectionBlock => ({
  type: "section",
  keep_narrow: false,
  content,
});

const render = (block: SectionBlock, listenRow: boolean) =>
  renderSection(
    block,
    undefined,
    undefined,
    undefined,
    true,
    undefined,
    listenRow,
  );

describe("a CTA's href stays inside its attribute (DOD-3 H-1)", () => {
  for (const listenRow of [false, true]) {
    it(`no markup escapes a hostile href — ${listenRow ? "listen pill" : "plain button"}`, () => {
      const html = render(
        section([{ type: "cta", label: "Listen", href: HOSTILE }]),
        listenRow,
      );
      expect(html).not.toMatch(/<meta\b/i);
      // Exactly one <a>, and its href attribute runs to the escaped quote, not past it.
      expect(html.match(/<a\b/g)).toHaveLength(1);
      expect(html).toContain("&quot;&gt;&lt;meta");
    });
  }

  it("an ordinary query string is escaped once, not twice (the browser decodes &amp; back to &)", () => {
    const html = render(
      section([
        { type: "cta", label: "Go", href: "https://example.com/p?a=1&b=2" },
      ]),
      false,
    );
    expect(html).toContain('href="https://example.com/p?a=1&amp;b=2"');
    expect(html).not.toContain("&amp;amp;");
  });

  it("a prose link is escaped once too (it already was; this pins it)", () => {
    const html = render(
      section([
        {
          type: "p",
          inlines: [
            {
              type: "text",
              text: "see",
              href: "https://example.com/p?a=1&b=2",
            },
          ],
        },
      ]),
      false,
    );
    expect(html).toContain('href="https://example.com/p?a=1&amp;b=2"');
    expect(html).not.toContain("&amp;amp;");
  });
});
