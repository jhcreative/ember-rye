// slugify (BLOCKS-09) — turn a heading's text into a stable, attribute-safe anchor id for
// the in-page Table of Contents. Output is `[a-z0-9-]` (the same shape family as the
// backend SLUG_REGEX), so it is safe as both an `id` and a `#fragment` with no escaping,
// and it reads cleanly in the URL bar. Diacritics are folded (NFKD + combining-mark strip)
// so "Café" → "cafe"; runs of non-alphanumerics collapse to a single hyphen; the result is
// capped and trimmed. An empty/emoji-only heading falls back to "section" (a valid anchor,
// never an empty id) — the caller dedupes collisions.

const MAX_SLUG_LEN = 60;

// U+0300–U+036F = the combining diacritical marks NFKD splits an accented letter into.
// Built from an ASCII escape string so the source carries no literal combining chars.
const COMBINING_MARKS = new RegExp("[\\u0300-\\u036f]", "g");

export function slugify(text: string): string {
  const base = text
    .normalize("NFKD")
    .replace(COMBINING_MARKS, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-") // any run of non-alphanumerics → one hyphen
    .replace(/^-+/, "") // trim leading hyphens
    .slice(0, MAX_SLUG_LEN)
    .replace(/-+$/, ""); // trim trailing hyphens (incl. one the slice may have left)
  return base || "section";
}
