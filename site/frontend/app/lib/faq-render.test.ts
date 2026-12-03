import { describe, it, expect } from "vitest";

import { renderFaq } from "./faq-render";
import { faqPageJsonLd } from "./faq-jsonld";
import type { components } from "./api/types.gen";

type FaqBlock = components["schemas"]["FaqBlock"];

const faq = (): FaqBlock => ({
  type: "faq",
  title: "Frequently asked",
  questions: [
    {
      type: "question",
      prompt: [{ text: "What’s your return policy?" }],
      answer: [{ type: "p", inlines: [{ type: "text", text: "30 days, no questions." }] }],
    },
  ],
});

describe("renderFaq (BLOCKS-09)", () => {
  it("renders each question as a collapsed-by-default disclosure with the answer in the DOM", () => {
    const html = renderFaq(faq());
    expect(html).toContain('<section class="tlr-faq"');
    expect(html).toContain('<h2 class="tlr-faq-title">Frequently asked</h2>');
    // The question is the disclosure summary; the answer is present (legible to search)
    // even though closed by default (no `open`).
    expect(html).toContain("What’s your return policy?");
    expect(html).toContain("<p>30 days, no questions.</p>");
    expect(html).toContain("data-tlr-disclosure");
    expect(html).not.toContain(" open>");
  });

  it("is honest-empty when no question has a prompt", () => {
    expect(renderFaq({ type: "faq", questions: [] })).toBe("");
  });

  it("drops empty answer paragraphs (a stray blank line never renders an empty <p>)", () => {
    const block: FaqBlock = {
      type: "faq",
      questions: [
        {
          type: "question",
          prompt: [{ text: "Q" }],
          answer: [
            { type: "p", inlines: [{ type: "text", text: "A" }] },
            { type: "p", inlines: [] },
          ],
        },
      ],
    };
    const html = renderFaq(block);
    expect(html).toContain("<p>A</p>");
    expect(html).not.toContain("<p></p>");
  });
});

describe("faqPageJsonLd (BLOCKS-09 AEO)", () => {
  it("emits FAQPage with a Question/acceptedAnswer per complete entry", () => {
    const json = faqPageJsonLd(faq());
    expect(json).not.toBeNull();
    const doc = JSON.parse(json!);
    expect(doc["@type"]).toBe("FAQPage");
    expect(doc.mainEntity[0]["@type"]).toBe("Question");
    expect(doc.mainEntity[0].acceptedAnswer.text).toBe("30 days, no questions.");
  });

  it("returns null when no question has BOTH a prompt and an answer", () => {
    expect(faqPageJsonLd({ type: "faq", questions: [{ type: "question", prompt: [{ text: "Q" }], answer: [] }] })).toBeNull();
  });

  it("escapes `<` so an author value cannot break out of the <script>", () => {
    const block: FaqBlock = {
      type: "faq",
      questions: [
        {
          type: "question",
          prompt: [{ text: "</script><script>alert(1)</script>" }],
          answer: [{ type: "p", inlines: [{ type: "text", text: "x" }] }],
        },
      ],
    };
    const json = faqPageJsonLd(block)!;
    expect(json).not.toContain("</script>");
    expect(json).toContain("\\u003c");
  });
});
