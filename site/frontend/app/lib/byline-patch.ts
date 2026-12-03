// BACKLOG-0209 — the byline rides the page save ONLY when the editor changed it.
//
// Changing a byline is editor-tier on the server (an author does not choose the name it is
// published under), and the whole PUT fails if any one field is refused. The editor has no
// viewer role to disable the field with, so the save boundary owns the rule instead: an
// untouched byline is never sent, and an author's autosave can never 403 on a field it did
// not touch. The server still accepts the stored value sent back, so this is belt, not the
// only wall.

/** Collapse whitespace the way the server stores it; blank is "not set". */
function normalise(value: string): string {
  return value.split(/\s+/).filter(Boolean).join(" ");
}

/**
 * The PUT fragment for the byline: `{}` when unchanged from what the page loaded with,
 * else `{ byline }` — a trimmed name, or `null` to clear it.
 */
export function bylinePatch(current: string, initial: string): { byline?: string | null } {
  const next = normalise(current);
  if (next === normalise(initial)) return {};
  return { byline: next || null };
}
