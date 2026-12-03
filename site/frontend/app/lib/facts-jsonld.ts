// Facts → schema.org `additionalProperty` (BACKLOG-0506, Madi). Each row of a page's Facts blocks
// becomes one PropertyValue: the label its `name`, the values its `value` (joined in order).
//
// ONLY WHERE THE TYPE TAKES IT. schema.org defines `additionalProperty` on Product, Place,
// QualitativeValue, QuantitativeValue and MerchantReturnPolicy. A post's node is a BlogPosting
// (a CreativeWork), which does not take it, so a post's facts are stated by the `<dl>` alone and
// this adds nothing to its node: claiming a property the type does not define is an error a
// validator reports, not extra credit. A Product or Place node built for the page calls
// `withFactsProperties` and gets them.

import type { components } from "./api/types.gen";

type FactsBlock = components["schemas"]["FactsBlock"];

export const FACTS_PROPERTY_TYPES: ReadonlySet<string> = new Set([
  "Product",
  "Place",
]);

export type PropertyValue = {
  "@type": "PropertyValue";
  name: string;
  value: string;
};

export function factsAdditionalProperty(
  blocks: readonly { type: string }[],
): PropertyValue[] {
  const out: PropertyValue[] = [];
  for (const block of blocks) {
    if (block.type !== "facts") continue;
    for (const row of (block as FactsBlock).rows ?? []) {
      const name = (row.label ?? "").trim();
      const value = (row.values ?? [])
        .map((v) => (v.text ?? "").trim())
        .filter(Boolean)
        .join(", ");
      if (name && value) out.push({ "@type": "PropertyValue", name, value });
    }
  }
  return out;
}

/** The hook: `node` with the page's facts as `additionalProperty` when its type takes them; the
 *  node unchanged (same object) otherwise, or when the page has no facts. */
export function withFactsProperties<T extends { "@type"?: unknown }>(
  node: T,
  blocks: readonly { type: string }[],
): T | (T & { additionalProperty: PropertyValue[] }) {
  const types = Array.isArray(node["@type"]) ? node["@type"] : [node["@type"]];
  if (!types.some((t) => typeof t === "string" && FACTS_PROPERTY_TYPES.has(t)))
    return node;
  const props = factsAdditionalProperty(blocks);
  return props.length ? { ...node, additionalProperty: props } : node;
}
