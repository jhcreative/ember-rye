// BACKLOG-0421 — the client half of the Section eyebrow (schemas/section_eyebrow.py): plain
// text, at most 80, stripped; blank is no eyebrow and removes the key (absent, never null, T-1),
// so a Section without one sends exactly what v1.1.0 stored.

export const SECTION_EYEBROW_MAX = 80;

/** The `eyebrow` key a normalized Section carries: `{eyebrow}` when there is text, else `{}`.
 *  Stripped and capped like the schema, so a coerced Section never 422s at the edge. */
export function sectionEyebrowKey(v: unknown): { eyebrow?: string } {
  if (typeof v !== "string") return {};
  const text = v.trim().slice(0, SECTION_EYEBROW_MAX);
  return text ? { eyebrow: text } : {};
}

/** The Section with `draft` as its eyebrow (stripped); a blank draft removes the key. */
export function withSectionEyebrow<T extends { eyebrow?: string | null }>(block: T, draft: string): T {
  const next = { ...block };
  const { eyebrow } = sectionEyebrowKey(draft);
  if (eyebrow) next.eyebrow = eyebrow;
  else delete next.eyebrow;
  return next;
}
