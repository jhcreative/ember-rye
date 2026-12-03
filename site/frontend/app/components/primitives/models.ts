// Variant types for the layout primitives. The type enumerates the variant set;
// each primitive takes it as a prop and selects the matching mixin-emitted class
// via styles[gap]. One type → many primitives — "build up from types."
export type Gap = "narrow" | "medium" | "wide";
