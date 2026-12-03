// BACKLOG-0416 — the client mirror of the schema's Section anchor rule, split out of section-model.ts
// (BACKLOG-0233). section-model re-exports both names.

/** The schema's anchor rule (`SECTION_ANCHOR_PATTERN` + the reserved `tlr-`
 *  prefix, schemas/blocks.py), mirrored so the editor never sends what the API refuses. */
export const SECTION_ANCHOR_RE = /^[a-z][a-z0-9-]{0,59}$/;
export function isSectionAnchor(v: unknown): v is string {
  return typeof v === "string" && SECTION_ANCHOR_RE.test(v) && !v.startsWith("tlr-");
}

/** BACKLOG-0425 — what the Anchor field says about a draft, in the schema's own terms
 *  (schemas/section_anchor.py), or undefined when the draft may be saved. Empty is valid: it
 *  means no anchor. A draft that breaks the rule is never sent (PQ-21), so the stored anchor
 *  stays the last valid one, and the message says that too. */
export function sectionAnchorError(draft: string): string | undefined {
  if (draft.startsWith("tlr-")) {
    return "An anchor may not start with 'tlr-' (reserved for the page's own ids). Not saved.";
  }
  if (draft === "" || SECTION_ANCHOR_RE.test(draft)) return undefined;
  return "Lowercase letters, digits and hyphens, starting with a letter. Not saved.";
}

/** The Section with `draft` as its anchor; an empty draft removes the key (0416 T-1). */
export function withSectionAnchor<T extends { anchor?: string | null }>(block: T, draft: string): T {
  const next = { ...block };
  if (draft) next.anchor = draft;
  else delete next.anchor;
  return next;
}
