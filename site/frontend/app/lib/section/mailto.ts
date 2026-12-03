// BACKLOG-0427 — the client mirror of core/href.py's mail rule (`safe_inline_href`, Orly's
// ruling, RTS-6). ONE plain `mailto:` address may be a PROSE run's link — a paragraph, a list
// item, a small print, a table cell — and nothing else: a CTA, a redirect or a quote's source
// stays on safeHref and refuses it. Both the editor (href-client.ts) and the renderer
// (section-render.ts) read THIS rule, so the field, the page and the server agree (ADR-0017 §5).
//
// SECURITY — what each refusal defends against (identical to core/href.py; a divergence is a
// leak, so change both or neither):
//   • `?…` (cc / bcc / subject / body headers) → a click quietly copies a third party, or
//     pre-writes a message the visitor did not compose. No header, so no `?` at all.
//   • `,` / `;`              → a second recipient the visitor never sees in the sentence.
//   • `%`                    → percent-escapes: `%0D%0A` is an encoded CR/LF (header injection,
//     `mailto:a@b.co%0D%0ABcc:x@y.co`), `%3F`/`%2C` an encoded `?`/`,`. An address needs none.
//   • whitespace / controls  → the browser strips tab/LF/CR from an href before parsing, so
//     what we checked would not be what the mail client receives.
//   • `MAILTO:` / `Mailto:`  → scheme case tricks: one literal spelling, one shape to review.
// The address is a narrow ASCII subset: local `[A-Za-z0-9._+-]{1,64}` (no leading/trailing `.`,
// no `..`), one `@`, ≥ 2 labels `[A-Za-z0-9-]{1,63}` (no leading/trailing `-`), the last
// alphabetic 2–63; 254 at most. `tel:` is not admitted.

export const MAILTO_PREFIX = "mailto:";

// Verbatim core/href.py `_MSG_MAILTO`, so the field speaks the server's sentence.
export const MSG_MAILTO =
  "a mailto: link is 'mailto:' (lowercase) and one plain address, such as " +
  "mailto:name@example.com — no ?subject/cc/bcc, no second recipient, no %-escapes or spaces";

const MAX_ADDRESS = 254;
const LOCAL_RE = /^[A-Za-z0-9._+-]{1,64}$/;
const LABEL_RE = /^[A-Za-z0-9-]{1,63}$/;
const TLD_RE = /^[A-Za-z]{2,63}$/;
const REFUSED = new Set(["?", ",", ";", "%"]);

/** Trim ASCII whitespace only: JS trim() and Python strip() disagree past ASCII (U+FEFF, U+0085),
 *  and the server must reach the same verdict (core/href.py _ASCII_WS; PR review, Low-1). */
export function asciiTrim(v: string): string {
  return v.replace(/^[ \t\n\r\f\v]+|[ \t\n\r\f\v]+$/g, "");
}

/** True when the (trimmed) value claims the mail scheme in ANY case — the rule then decides. */
export function claimsMailto(trimmed: string): boolean {
  return trimmed.slice(0, MAILTO_PREFIX.length).toLowerCase() === MAILTO_PREFIX;
}

function addressOk(addr: string): boolean {
  if (addr === "" || addr.length > MAX_ADDRESS) return false;
  for (const c of addr) {
    const code = c.codePointAt(0) ?? 0;
    if (REFUSED.has(c) || /\s/.test(c) || code < 0x20 || code === 0x7f) return false;
  }
  const at = addr.indexOf("@");
  if (at < 0 || addr.indexOf("@", at + 1) >= 0) return false; // exactly one `@`
  const local = addr.slice(0, at);
  const domain = addr.slice(at + 1);
  if (!LOCAL_RE.test(local) || local.startsWith(".") || local.endsWith(".") || local.includes(".."))
    return false;
  const labels = domain.split(".");
  if (labels.length < 2) return false;
  if (!labels.every((l) => LABEL_RE.test(l) && !l.startsWith("-") && !l.endsWith("-")))
    return false;
  return TLD_RE.test(labels[labels.length - 1]);
}

/** The exact lowercase `mailto:` and one plain address after it, nothing more. */
export function isPlainMailto(trimmed: string): boolean {
  return trimmed.startsWith(MAILTO_PREFIX) && addressOk(trimmed.slice(MAILTO_PREFIX.length));
}
