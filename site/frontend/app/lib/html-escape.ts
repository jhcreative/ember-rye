// The single HTML-escape primitive for system-generated markup (PQ-4 / Rule of
// Three). Extracted 2026-06-23 (BLOCKS-05) after Cesar flagged the rule had fired:
// the same five-character escaper existed as four hand-rolled copies
// (feed-template `escapeHtml`, gallery-render `escapeHtml`, pillar-slot
// `escapeHtml`, section-render `esc`). One definition now; every emitter imports it.
//
// SECURITY (the load-bearing reason this is one function — pedagogical, per the
// security-domain comment override: this is the multi-tenant XSS escape primitive):
// every value that an author/agency types and that surfaces on a PUBLIC page passes
// through here before it becomes element content or a double/single-quoted attribute
// value. Escaping these five characters is what makes author text inert:
//
//   - `<` / `>`  → a `<script>` in alt/caption/title lands as the characters
//     `&lt;script&gt;`, never a live tag (element-content injection).
//   - `"` / `'`  → a quote cannot terminate an attribute value and start a new
//     attribute (attribute breakout / attribute injection).
//   - `&` FIRST  → so we never double-escape an entity we introduce in the later
//     replaces (e.g. turning a literal `&` into `&amp;` once, not `&amp;amp;`).
//
// The order is load-bearing: `&` must be replaced before the others, or the `&` we
// add for `&lt;`/`&quot;`/etc. would itself be re-escaped on a second pass. We escape
// ONCE — the input is the raw author string, so there is no double-decode.

/**
 * HTML-escape the five characters special in element content and in quoted
 * attribute values. The single escaping primitive for all system-generated markup.
 */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;") // FIRST — so we never double-escape an entity we add below
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
