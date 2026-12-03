import { describe, expect, it } from "vitest";

import { renderFacts } from "./facts-render";
import { factsAdditionalProperty, withFactsProperties } from "./facts-jsonld";
import type { components } from "./api/types.gen";

type FactsBlock = components["schemas"]["FactsBlock"];

const facts = (rows: FactsBlock["rows"]): FactsBlock => ({
  type: "facts",
  rows,
});

describe("renderFacts (BACKLOG-0506)", () => {
  it("is a <dl>: a row is a <div> of one <dt> and a <dd> per value", () => {
    const html = renderFacts(
      facts([
        {
          label: "Metals",
          values: [{ text: "Gold", href: "/tags/gold" }, { text: "Silver" }],
        },
        { label: "Stones", values: [{ text: "Sapphire" }] },
      ]),
    );
    expect(html).toBe(
      '<dl class="tlr-facts">' +
        '<div class="tlr-facts__row"><dt>Metals</dt><dd><a class="tlr-facts__link" href="/tags/gold">Gold</a></dd><dd>Silver</dd></div>' +
        '<div class="tlr-facts__row"><dt>Stones</dt><dd>Sapphire</dd></div>' +
        "</dl>",
    );
  });

  it("escapes every label and value; an off-site link opens in a new tab", () => {
    const html = renderFacts(
      facts([
        {
          label: "<b>x</b>",
          values: [{ text: 'a"&<', href: "https://example.com/?a=1&b=2" }],
        },
      ]),
    );
    expect(html).toContain("<dt>&lt;b&gt;x&lt;/b&gt;</dt>");
    expect(html).toContain(
      '<a class="tlr-facts__link" href="https://example.com/?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">a&quot;&amp;&lt;</a>',
    );
  });

  it("a refused href renders the value as text, never a link", () => {
    for (const href of [
      "javascript:alert(1)",
      "//evil.example",
      "/\\evil",
      "http://x.example",
    ]) {
      const html = renderFacts(
        facts([{ label: "Tags", values: [{ text: "x", href }] }]),
      );
      expect(html).toContain("<dd>x</dd>");
      expect(html).not.toContain("<a");
    }
  });

  it("is honest-empty: no rows, or rows without a label or a value, render nothing", () => {
    expect(renderFacts(facts([]))).toBe("");
    expect(
      renderFacts(
        facts([
          { label: " ", values: [{ text: "x" }] },
          { label: "L", values: [{ text: " " }] },
        ]),
      ),
    ).toBe("");
  });
});

describe("facts → additionalProperty (BACKLOG-0506, Madi)", () => {
  const blocks = [
    { type: "section" },
    facts([
      { label: "Metals", values: [{ text: "Gold" }, { text: "Silver" }] },
      { label: "Empty", values: [{ text: " " }] },
    ]),
  ];

  it("maps each row to a PropertyValue, values joined in order", () => {
    expect(factsAdditionalProperty(blocks)).toEqual([
      { "@type": "PropertyValue", name: "Metals", value: "Gold, Silver" },
    ]);
  });

  it("is added only where the type takes it: a Product does, a BlogPosting does not", () => {
    expect(
      withFactsProperties({ "@type": "Product", name: "Ring" }, blocks),
    ).toEqual({
      "@type": "Product",
      name: "Ring",
      additionalProperty: [
        { "@type": "PropertyValue", name: "Metals", value: "Gold, Silver" },
      ],
    });
    const post = { "@type": "BlogPosting", headline: "Ring" };
    expect(withFactsProperties(post, blocks)).toBe(post);
    const bare = { "@type": "Product" };
    expect(withFactsProperties(bare, [{ type: "section" }])).toBe(bare);
  });
});
