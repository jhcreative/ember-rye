// The ONE JSON-LD serializer (BLOG-02b / ADR-0041). Every `<script type="application/
// ld+json">` block on the site is produced here, so the `<`-escape guard lives in exactly
// one place instead of being re-typed at each emitter (it was, five times — and root.tsx's
// Organization node had already dropped the guard; this collapses that drift risk, PQ-4).
//
// SAFETY (why the escape, pedagogical per the security-domain override): a JSON-LD document
// carries author/third-party text (a post title, a review body, a site name). Serialized
// verbatim into an inline <script>, a value containing `</script>` or `<!--` would terminate
// the element early and inject markup. Replacing every `<` with its `<` JSON unicode
// escape keeps the bytes valid JSON (a parser restores `<`) while making it impossible for
// any value to close the script element. This is the established Tailor posture (feed-jsonld /
// gallery-jsonld / faq-jsonld / feed-reviews) — now shared, not copied.

// BACKLOG-0583 (Madi) — no-runts typography (PQ-5e) binds a name's last words with U+00A0, and
// a narrow no-break space (U+202F) can arrive the same way. On screen they are typography; in
// JSON-LD they make a name a different string from the one a person types and searches for.
// JSON.stringify writes both through as literal characters (it escapes neither), and inside a
// JSON document they can only sit inside a string (a value, or a key no builder writes), so
// swapping them on the serialized text is the swap in every string value, nested ones
// included. The node itself is not touched, so the page that rendered the same text keeps its
// no-break.
const NO_BREAK_SPACES = /[\u00a0\u202f]/g;

/**
 * Serialize a schema.org node to a `<script>`-safe JSON string: standard JSON with every
 * `<` escaped to `<`, and every no-break space a plain space (BACKLOG-0583). Modules and
 * core emitters build PLAIN OBJECTS and hand them here; they never serialize or escape
 * themselves (ADR-0041 — core owns the trust boundary).
 */
export function serializeJsonLd(node: unknown): string {
  return JSON.stringify(node)
    .replace(NO_BREAK_SPACES, " ")
    .replace(/</g, "\\u003c");
}
