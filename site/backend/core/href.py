r"""The single source of truth for the public-href edge rule (ADR-0021 / ADR-0023 §7).

A user-authored `href` (a gallery item's link, an inline run's link, a media
embed URL) lands inside an `<a href>`/embed on a PUBLIC page. That makes it the
one untrusted-at-render dimension of the otherwise-first-party content model, so
the value is shape-validated *at the API edge* before it can reach the DB.

SECURITY — what this defends against and why each branch exists:

  - `javascript:` / `vbscript:` → script execution on click. The classic stored-XSS
    vector for an `<a href>`. Rejected.
  - `data:`                     → a `data:text/html` URL can carry an inline document
    (script included) that executes in the page's origin on navigation. Rejected.
  - `http:` (non-TLS absolute)  → mixed-content + an unencrypted off-site redirect we
    would be vouching for from a TLS page. Rejected (use `https://`).
  - `//host` (protocol-relative)→ silently inherits the page scheme and points OFF-SITE;
    an open-redirect / phishing primitive that is easy to mistake for a path. Rejected.
  - `/\host` / `/<tab>/host`     → a DISGUISED protocol-relative link. The browser maps
    `\`→`/` in a path and strips tab/LF/CR before parsing, so a value that looks
    site-relative (leading `/`) resolves to `//host` → off-site. Rejected (Orly Low, AC-4).

  Accepted, and ONLY these:
  - `https://…`  — an explicit, encrypted absolute link.
  - `/…`         — a site-relative path (same-origin, cannot leave the site).
  - `#…`         — an in-page fragment.

This is a strict allow-list (default-deny): anything not matching one of the three
accepted forms is rejected, so a novel scheme we never enumerated still fails closed.
The rule is deliberately tiny and reused verbatim by every schema that accepts a
public href, so there is exactly one definition to review and keep airtight (DRY,
Fowler) — `schemas/galleries.py` and `schemas/blocks.py` both import THIS.

`None`/empty normalizes to `None` (an absent link), never an error — an empty link
field is a legitimate "no link", distinct from a *present but unsafe* value.
"""

from __future__ import annotations

import re

# Characters the WHATWG URL parser REMOVES from a URL before parsing it (ASCII
# tab, LF, CR). A browser deletes these from an `href` attribute first, so
# `/<tab>/host` collapses to `//host` (off-site) even though the stored string
# looked site-relative. We strip the same set when probing for the disguised
# protocol-relative form below, so the edge sees what the browser will (AC-4).
_URL_STRIPPED_WS = {0x09, 0x0A, 0x0D}

# Message reused for every disguise of the protocol-relative off-site primitive
# (`//host`, `/\host`, `/<tab>/host`) so the client mirror (href-client.ts) can
# speak ONE verbatim string per failure class — no client/server message drift.
_MSG_PROTOCOL_RELATIVE = (
    "href cannot be protocol-relative (//…) — use https:// or a relative path"
)
_MSG_ALLOWLIST = "href must be https:// or a site-relative path ('/…' or '#…')"


def safe_href(v: str | None) -> str | None:
    """Validate a public href against the allow-list, or raise `ValueError`.

    Returns the trimmed value when accepted; `None` for an absent/blank link.
    Raises `ValueError` (which Pydantic surfaces as a 422 at the edge) for any
    value that is present but does not match one of the three accepted forms.
    """
    if v is None:
        return None
    v = v.strip()
    if v == "":
        return None
    # Protocol-relative (`//host`) is checked BEFORE the `/`-prefix accept below,
    # because `//evil.example` also starts with `/` — order is load-bearing.
    if v.startswith("//"):
        raise ValueError(_MSG_PROTOCOL_RELATIVE)
    # The DISGUISED protocol-relative form (Orly 2026-06-26 Low, AC-4): a value
    # that LOOKS site-relative — leading `/`, so it slips the `//` check above and
    # the `/`-prefix accept below — but resolves OFF-SITE in the browser. Two ways
    # in, same root cause: the browser maps `\` → `/` in a path, and strips
    # tab/LF/CR before parsing. So `/\host` and `/<tab>/host` both normalise to
    # `//host` → protocol-relative → off-site. Probe the same way the browser
    # parses: drop the URL-stripped whitespace, treat `\` as `/`, and reject if the
    # value then begins with `//`. Refusing here keeps `core/href.py` the single
    # source of truth — the client mirror enforces the IDENTICAL rule (ADR-0017 §5).
    if v.startswith("/"):
        probe = "".join(c for c in v if ord(c) not in _URL_STRIPPED_WS)
        if probe[1:2] in ("/", "\\"):
            raise ValueError(_MSG_PROTOCOL_RELATIVE)
    if v.startswith("https://") or v.startswith("/") or v.startswith("#"):
        return v
    raise ValueError(_MSG_ALLOWLIST)


# ── BACKLOG-0427: `mailto:` in prose links, and ONLY there (Orly, RTS-6) ─────────────────────
#
# `safe_href` above is unchanged and stays the rule for every href that is a DESTINATION the
# site sends a visitor to: a redirect after signup, a CTA button, a quote's source, a gallery
# link, a credit. A mail link in one of those is refused as before. The one place a mail link
# belongs is an author's sentence ("write to create@example.com"), so `safe_inline_href` is
# the rule for an inline rich-text run's href (a Section paragraph, a list item, a small
# print, a table cell, an FAQ answer: every `TextRun`) and nothing else.
#
# What a mailto: URL can carry beyond an address is the threat, so this accepts the address
# and nothing beyond it. Each refusal below names what it defends against:
#
#   - `?…` (RFC 6068 "hfields")    → `?cc=` / `&bcc=` / `?body=` pre-fill the visitor's mail
#     client: a page could make a click quietly copy a third party, or pre-write a message
#     the visitor did not compose. No header is allowed, so no `?` at all.
#   - `,` or `;`                   → a second recipient. The visitor sees one address in the
#     sentence and sends to two.
#   - `%`                          → percent-escapes. `%0D%0A` is an encoded CR/LF, the
#     classic header-injection payload (`mailto:a@b.co%0D%0ABcc:x@y.co`), and `%3F` / `%2C`
#     are an encoded `?` / `,` that a mail client decodes back into the two refusals above.
#     An address never needs one, so none is allowed.
#   - whitespace / control chars   → the browser strips tab/LF/CR from an href before parsing
#     (see _URL_STRIPPED_WS), so what the edge saw would not be what the client receives.
#   - `MAILTO:` / `Mailto:`        → scheme case tricks. Browsers treat the scheme without
#     regard to case, but this rule (and its client mirror) matches ONE literal spelling, so
#     there is exactly one shape to review and no casing a filter downstream might miss.
#
# The address itself is a deliberately narrow, ASCII-only subset of RFC 5321: a local part of
# `[A-Za-z0-9._+-]{1,64}` that neither starts nor ends with `.` and has no `..`, one `@`, and
# a domain of at least two dot-separated labels `[A-Za-z0-9-]{1,63}` that neither start nor
# end with `-`, the last alphabetic and 2–63 long; 254 at most. No quoted local parts, no
# IP-literal domains, no internationalised forms: a small-business contact line never needs
# them, and every one is a parser-disagreement surface. `tel:` is NOT admitted (a follow-up,
# BACKLOG-0427).
#
# The client mirror (app/lib/section/mailto.ts) holds the IDENTICAL rule and message.

_MAILTO_PREFIX = "mailto:"
# The ends are trimmed of ASCII whitespace only. Python's strip() and JS's trim() disagree past
# ASCII (U+FEFF, U+0085), and the client mirror must reach the same verdict (PR review, Low-1).
_ASCII_WS = " \t\n\r\f\v"
_MAX_MAILTO_ADDRESS = 254
_MAILTO_LOCAL = re.compile(r"[A-Za-z0-9._+-]{1,64}")
_MAILTO_LABEL = re.compile(r"[A-Za-z0-9-]{1,63}")
_MAILTO_TLD = re.compile(r"[A-Za-z]{2,63}")
# Characters refused anywhere in the address, each for its reason above.
_MAILTO_REFUSED = frozenset("?,;%")
_MSG_MAILTO = (
    "a mailto: link is 'mailto:' (lowercase) and one plain address, such as "
    "mailto:name@example.com — no ?subject/cc/bcc, no second recipient, no %-escapes or spaces"
)


def _mailto_address_ok(addr: str) -> bool:
    if not addr or len(addr) > _MAX_MAILTO_ADDRESS:
        return False
    # Control characters and every kind of whitespace (a browser strips or rewrites them).
    if any(c in _MAILTO_REFUSED or c.isspace() or ord(c) < 0x20 or ord(c) == 0x7F for c in addr):
        return False
    local, at, domain = addr.partition("@")
    if not at or "@" in domain:  # exactly one `@`
        return False
    if not _MAILTO_LOCAL.fullmatch(local) or local[0] == "." or local[-1] == "." or ".." in local:
        return False
    labels = domain.split(".")
    if len(labels) < 2:
        return False
    if not all(
        _MAILTO_LABEL.fullmatch(lb) and lb[0] != "-" and lb[-1] != "-" for lb in labels
    ):
        return False
    return _MAILTO_TLD.fullmatch(labels[-1]) is not None


def safe_inline_href(v: str | None) -> str | None:
    """`safe_href`, plus ONE plain `mailto:` address — for an inline prose run's href only.

    Everything `safe_href` accepts is accepted unchanged; everything it refuses is refused
    with its message, except a value that begins `mailto:` in any case, which is held to
    the mail rule above and refused with `_MSG_MAILTO` when it breaks it.
    """
    if v is None:
        return None
    trimmed = v.strip(_ASCII_WS)
    if trimmed[: len(_MAILTO_PREFIX)].lower() != _MAILTO_PREFIX:
        return safe_href(v)
    # Only the exact lowercase spelling, then an address with nothing after it.
    if not trimmed.startswith(_MAILTO_PREFIX) or not _mailto_address_ok(
        trimmed[len(_MAILTO_PREFIX) :]
    ):
        raise ValueError(_MSG_MAILTO)
    return trimmed
