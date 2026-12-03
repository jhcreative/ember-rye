// Client mirror of the public-href edge rule (core/href.py — the SINGLE server
// source of truth). BLOCKS-03 AC-6: the Link field refuses an unsafe href IN THE
// EDITOR (not only at the server edge), surfaced as an inline own-UI field error
// (FORMS-02) rather than a silent drop. This is a CLIENT MIRROR (ADR-0017 §5): the
// backend re-validates on save and its 422 still wins; this exists so the author
// learns at the field, instantly, why a link is refused.
//
// SECURITY — this is part of the airtight-constraint gate (AC-2/AC-6, Orly signs).
// Each branch below defends the SAME thing core/href.py defends, so the rule is
// identical on both sides (a divergence is a leak). Comments name the threat per
// the security-domain override to the no-comments default.
//
//   Accepted, and ONLY these (strict allow-list, default-deny):
//     • https://…  — an explicit, encrypted absolute link.
//     • /…         — a site-relative path (same-origin; cannot leave the site).
//     • #…         — an in-page fragment.
//
//   Refused (each is a known stored-link attack the public page would carry):
//     • javascript:/vbscript: → script execution on click (the classic <a> XSS).
//     • data:                 → a data:text/html doc can execute in our origin.
//     • http: (non-TLS)       → mixed content + an unencrypted off-site redirect.
//     • //host (protocol-rel) → silently inherits the scheme, points OFF-SITE
//                               (open-redirect / phishing primitive).
//     • /\host, /<tab|LF|CR>/host → a DISGUISED protocol-relative link (Orly AC-4):
//                               the browser maps `\`→`/` in a path and strips
//                               tab/LF/CR before parsing, so a value that LOOKS
//                               site-relative resolves to `//host` → off-site.
//   Anything not matching one of the three accepted forms fails closed, so a
//   novel scheme we never enumerated is still refused.

import { MSG_MAILTO, asciiTrim, claimsMailto, isPlainMailto } from "./mailto";

export type HrefResult =
  | { ok: true; value: string | null }
  | { ok: false; message: string };

// Verbatim messages mirror core/href.py's ValueError strings so the field speaks
// the same language as the server (no two-message drift, PQ-5 honest).
const MSG_PROTOCOL_RELATIVE =
  "href cannot be protocol-relative (//…) — use https:// or a relative path";
const MSG_ALLOWLIST =
  "href must be https:// or a site-relative path ('/…' or '#…')";

// Characters the WHATWG URL parser REMOVES from a URL before parsing (ASCII tab, LF,
// CR). A browser deletes these from an `href` first, so `/<tab>/host` collapses to
// `//host` (off-site). We strip the same set when probing for the disguised
// protocol-relative form, so the field sees what the browser will (AC-4). This mirrors
// `core/href._URL_STRIPPED_WS` VERBATIM — one rule, both sides (ADR-0017 §5).
const URL_STRIPPED_WS = new Set([0x09, 0x0a, 0x0d]);

export function safeHrefClient(v: string | null | undefined): HrefResult {
  if (v == null) return { ok: true, value: null };
  const trimmed = v.trim();
  // An empty/blank link is a legitimate "no link" (clears the mark), never an
  // error — distinct from a present-but-unsafe value (core/href.py parity).
  if (trimmed === "") return { ok: true, value: null };
  // Protocol-relative is checked BEFORE the '/'-prefix accept below, because
  // "//evil.example" also starts with "/" — order is load-bearing (the exact
  // ordering core/href.py relies on).
  if (trimmed.startsWith("//")) return { ok: false, message: MSG_PROTOCOL_RELATIVE };
  // The DISGUISED protocol-relative form (Orly 2026-06-26 Low, AC-4): a value that
  // LOOKS site-relative (leading `/`, so it slips the `//` check above and the `/`
  // accept below) but the browser normalises to OFF-SITE `//host` — `/\host` (`\`→`/`)
  // and `/<tab|LF|CR>/host` (URL-stripped whitespace). Probe the same way the browser
  // parses: drop the URL-stripped whitespace, treat `\` as `/`, reject if the 2nd char
  // is then `/`/`\`. Same root cause, same VERBATIM message as core/href.py (no drift).
  if (trimmed.startsWith("/")) {
    const probe = Array.from(trimmed)
      .filter((c) => !URL_STRIPPED_WS.has(c.charCodeAt(0)))
      .join("");
    if (probe[1] === "/" || probe[1] === "\\") {
      return { ok: false, message: MSG_PROTOCOL_RELATIVE };
    }
  }
  if (
    trimmed.startsWith("https://") ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("#")
  ) {
    return { ok: true, value: trimmed };
  }
  return { ok: false, message: MSG_ALLOWLIST };
}

/** Convenience boolean for tests/UI: is this href acceptable as authored? */
export function isHrefSafe(v: string | null | undefined): boolean {
  return safeHrefClient(v).ok;
}

/** BACKLOG-0427 — the INLINE rule (core/href.py `safe_inline_href`): everything
 *  safeHrefClient accepts, plus ONE plain `mailto:` address (lib/section/mailto.ts). For a
 *  PROSE run's link only — the selection bubble's Link field and pasted links. A CTA, a
 *  quote source or a credit stays on safeHrefClient, where a mailto: is still refused. */
export function safeInlineHrefClient(v: string | null | undefined): HrefResult {
  const trimmed = asciiTrim(v ?? "");
  if (!claimsMailto(trimmed)) return safeHrefClient(v);
  return isPlainMailto(trimmed)
    ? { ok: true, value: trimmed }
    : { ok: false, message: MSG_MAILTO };
}
