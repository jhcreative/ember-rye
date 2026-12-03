import { describe, expect, it } from "vitest";

import { renderFacts } from "../facts-render";
import { withFactsProperties } from "../facts-jsonld";
import { serializeJsonLd } from "./serialize";

describe("serializeJsonLd (ADR-0041 — the one shared JSON-LD serializer)", () => {
  it("escapes every < so a hostile value cannot terminate the <script> element", () => {
    const out = serializeJsonLd({ headline: "</script><script>alert(1)</script>" });
    // No literal `</script>` (or any `<`) survives to close the inline script element.
    expect(out).not.toContain("</script>");
    expect(out).not.toMatch(/<(?!\\u)/); // no bare `<` at all
    expect(out).toContain("\\u003c/script");
  });

  it("stays valid JSON — a parser restores < so meaning is preserved", () => {
    const out = serializeJsonLd({ a: "1 < 2 & 3 > 0", nested: { b: "</x>" } });
    const round = JSON.parse(out.replace(/\\u003c/g, "<"));
    expect(round).toEqual({ a: "1 < 2 & 3 > 0", nested: { b: "</x>" } });
  });

  it("passes ordinary content through unchanged (only < is touched)", () => {
    const out = serializeJsonLd({ "@type": "WebPage", name: "About Us" });
    expect(out).toBe('{"@type":"WebPage","name":"About Us"}');
  });
});

// BACKLOG-0583 (Madi) — no-runts typography (PQ-5e) puts U+00A0 in names on screen; a machine
// reading the JSON-LD must get the string a person types. The serializer is the one place every
// node passes through, so the swap lives there and the page keeps its no-break.
describe("serializeJsonLd · no-break spaces become plain spaces (BACKLOG-0583)", () => {
  const NBSP = " ";
  const NNBSP = " ";

  it("turns U+00A0 and U+202F into a plain space in every string value, nested ones too", () => {
    const out = JSON.parse(
      serializeJsonLd({
        name: `wedding &${NBSP}engagement`,
        itemListElement: [{ name: `bangles &${NBSP}cuffs` }, { name: `10${NNBSP}%` }],
      }),
    );
    expect(out).toEqual({
      name: "wedding & engagement",
      itemListElement: [{ name: "bangles & cuffs" }, { name: "10 %" }],
    });
  });

  it("leaves the node it was given, and so the rendered page, untouched", () => {
    const row = { label: "Category", values: [{ text: `wedding &${NBSP}engagement` }] };
    const html = renderFacts({ type: "facts", rows: [row] });
    const node = withFactsProperties({ "@type": "Product", name: `rings &${NBSP}bands` }, [
      { type: "facts", rows: [row] } as { type: string },
    ]);
    const json = serializeJsonLd(node);
    expect(html).toContain(`wedding &amp;${NBSP}engagement`);
    expect(node.name).toBe(`rings &${NBSP}bands`);
    expect(json).not.toMatch(/[  ]/);
    expect(JSON.parse(json)).toMatchObject({
      name: "rings & bands",
      additionalProperty: [{ name: "Category", value: "wedding & engagement" }],
    });
  });
});
