// FAQPage JSON-LD for the FAQ block (BLOCKS-09 — AEO, Madi). Server-side structured data
// so an answer engine reads the Q&A as machine-readable FAQ, derived from the SAME questions
// the human sees (they cannot drift — PQ-5 parity). Only questions with BOTH a prompt AND a
// non-empty answer are emitted (Google's FAQPage requires both); return null when none
// qualify (never assert an empty FAQ).
//
// SAFETY: serialize then escape `<` → < so an author value containing `</script>` can't
// break out of the <script type="application/ld+json"> element (the feed-jsonld posture).

import type { components } from "./api/types.gen";
import { serializeJsonLd } from "./jsonld/serialize";

type FaqBlock = components["schemas"]["FaqBlock"];
type Question = components["schemas"]["Question"];

function promptText(q: Question): string {
  return (q.prompt ?? []).map((i) => i.text).join("").trim();
}

function answerPlainText(q: Question): string {
  return (q.answer ?? [])
    .map((p) => (p.inlines ?? []).map((i) => (i as { text?: string }).text ?? "").join(""))
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .join("\n\n");
}

export function faqPageJsonLd(block: FaqBlock): string | null {
  const qs = (block.questions ?? []).filter((q) => promptText(q) && answerPlainText(q));
  if (qs.length === 0) return null;
  const doc = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: qs.map((q) => ({
      "@type": "Question",
      name: promptText(q),
      acceptedAnswer: { "@type": "Answer", text: answerPlainText(q) },
    })),
  };
  return serializeJsonLd(doc);
}
