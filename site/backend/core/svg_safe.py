"""SVG upload sanitisation (ICON-01 / Orly, BP-6).

An uploaded SVG is **untrusted markup that a browser will execute as a document**. Served
naively it is a stored-XSS vector: `<script>`, `on*` event handlers, `javascript:` URIs,
`<foreignObject>` (embeds arbitrary HTML), and external references (`<use href=...>`,
`<image href=...>`, CSS `@import`/`url()`) can run script or exfiltrate / SSRF on render.
This module is the gate every SVG passes before it is stored or handed to the rasterizer.

POSTURE — fail closed, not silently strip. A real icon export has none of the dangerous
constructs; their PRESENCE signals either a malicious file or a non-icon, so we REJECT the
whole upload with a clear code rather than quietly mutate it and accept. (The router pairs
this with serve-time hardening — `Content-Type: image/svg+xml`, `X-Content-Type-Options:
nosniff`, a restrictive CSP — so even a future parser gap is defended in depth.)

PARSING is done with `defusedxml` (already a dependency for feed XML): it forbids DTDs and
entity expansion, closing XXE and billion-laughs on the parse itself, BEFORE we inspect the
tree. The accepted, re-serialized markup is what we store — never the raw bytes.
"""

from __future__ import annotations

import re
from xml.etree.ElementTree import Element, register_namespace, tostring

from defusedxml.ElementTree import fromstring as safe_fromstring

# Serialize with the SVG namespace as the DEFAULT (no `ns0:` prefix noise), so the stored,
# re-serialized markup is clean idiomatic SVG — `<svg xmlns=…>`, not `<ns0:svg …>`.
register_namespace("", "http://www.w3.org/2000/svg")

#: Hard cap on accepted markup size. An icon is small; this bounds parser/render work on
#: untrusted input (a multi-MB "SVG" is not an icon — refuse before parsing).
MAX_SVG_BYTES = 256 * 1024

#: Element local-names we refuse outright — each can execute script or embed a foreign
#: document / raster: <script> (JS), <foreignObject> (arbitrary HTML), <image> (external
#: raster fetch on render → SSRF/leak; an icon never needs one).
_FORBIDDEN_TAGS = frozenset({"script", "foreignobject", "image"})

#: Attribute local-names that carry a reference we must police. Any of these pointing
#: OUTWARD (a scheme or protocol-relative URL) is refused; only same-document `#id`
#: fragments are allowed (gradient/clip refs).
_REF_ATTRS = frozenset({"href", "src"})


#: What a URL parser ignores inside a scheme: ASCII whitespace and C0 controls (and DEL). The
#: token scan reads a value with these removed, so `java<TAB>script:` is still `javascript:`.
_URL_IGNORED = re.compile(r"[\x00-\x20\x7f]")

#: Substrings that are never legitimate in an icon's attribute or <style> text. Matched
#: case-insensitively on the normalized value.
_DANGER_TOKENS = ("javascript:", "expression(", "@import", "data:text/html", "<!entity", "&#")

#: A CSS escape: up to six hex digits and one optional whitespace, or any other escaped char.
#: `\75 rl(` IS `url(` to a CSS parser, so the url scan reads values with these decoded.
_CSS_ESCAPE = re.compile(r"\\([0-9a-fA-F]{1,6})[ \t\n\r\f]?|\\(.)", re.DOTALL)

#: CSS functions that fetch a resource without `url(` (an image-set, image() or src() string).
#: An icon has no use for them in any attribute (BACKLOG-0580).
_FETCHING_FUNCTIONS = re.compile(r"(?:image-set|image|src)\(")

#: Every `url(` argument, as the scan reads it (escapes decoded, whitespace removed, lowercased).
_URL_ARG = re.compile(r"url\(([^)]*)\)?")


def _css_unescape(value: str) -> str:
    """`value` with CSS escapes decoded, as a CSS parser tokenizes it. An escape naming no
    character (zero, a surrogate, past U+10FFFF) is the replacement character, per CSS Syntax."""

    def one(m: re.Match[str]) -> str:
        if m[2] is not None:
            return m[2]
        cp = int(m[1], 16)
        return "\ufffd" if cp == 0 or 0xD800 <= cp <= 0xDFFF or cp > 0x10FFFF else chr(cp)

    return _CSS_ESCAPE.sub(one, value)


def _fetches_outward(value: str) -> bool:
    """Does this attribute value, read as CSS, fetch anything but a same-document fragment?

    BACKLOG-0580: a paint or effect attribute (`fill`, `stroke`, `filter`, `mask`, `cursor`,
    ...) takes a CSS value, and `url()` there is a fetch, so `fill="url(https://...)"` calls a
    third party from the site's own image. An animation's `to`, `from`, `values` and `by` assign
    the same value at render time. Every attribute is read, not a list: a list misses the next
    one. Only `url(#id)` survives, quoted or not."""
    css = _URL_IGNORED.sub("", _css_unescape(value)).lower()
    if _FETCHING_FUNCTIONS.search(css):
        return True
    return any(not m[1].strip("'\"").startswith("#") for m in _URL_ARG.finditer(css))


class SvgError(Exception):
    """An SVG the gate refuses, with a stable code (router → 422; copy in the registry).

    Codes: SVG_TOO_LARGE, SVG_MALFORMED (not parseable / not rooted at <svg>),
    SVG_UNSAFE (a forbidden construct — script, handler, external ref, …).
    """

    def __init__(self, code: str) -> None:
        self.code = code
        super().__init__(code)


def _localname(tag: object) -> str:
    """`{ns}svg` → `svg`, lowercased. Namespace-agnostic so a hostile namespace prefix
    can't smuggle a `<script>` past a prefix-sensitive check."""
    s = str(tag)
    return s.rsplit("}", 1)[-1].lower()


def _check_attrs(el: Element) -> None:
    """Refuse event handlers, dangerous URIs, and external references on one element."""
    for raw_name, raw_value in el.attrib.items():
        name = _localname(raw_name)
        value = (raw_value or "").strip()
        low = _URL_IGNORED.sub("", value).lower()
        # Event handlers: any on* attribute (onload, onclick, onmouseover, …) is script.
        if name.startswith("on"):
            raise SvgError("SVG_UNSAFE")
        # Known-dangerous tokens anywhere in a value (javascript: URIs, CSS @import/
        # expression(), an HTML data URI, a smuggled entity).
        if any(tok in low for tok in _DANGER_TOKENS):
            raise SvgError("SVG_UNSAFE")
        # Reference attributes (href/src, incl. the xlink:href whose localname is href):
        # allow ONLY a same-document fragment. Anything with a scheme or // is external.
        if name in _REF_ATTRS and value and not value.startswith("#"):
            raise SvgError("SVG_UNSAFE")
        # BACKLOG-0544: `attributeName` names the attribute an animation assigns at render time,
        # after this check ran. Naming a reference attribute (any prefix, case or whitespace:
        # `xlink:href` is href) could set a link, and naming an `on*` handler could set script.
        # Refused on ANY element, not a list of animation tags: a list misses `animateColor` and
        # whatever the next spec adds. An icon animates paint, never a link or a handler.
        target = value.rsplit(":", 1)[-1].strip().lower()
        if name == "attributename" and (target in _REF_ATTRS or target.startswith("on")):
            raise SvgError("SVG_UNSAFE")
        # BACKLOG-0580: a url() in any attribute (fill, stroke, an animation's to/values/from)
        # names a same-document fragment, or the SVG is refused.
        if _fetches_outward(value):
            raise SvgError("SVG_UNSAFE")
        # An inline style attribute gets the same token scan (url() to an external host,
        # javascript:, expression()).
        if name == "style" and ("url(" in low or "javascript:" in low or "expression(" in low):
            raise SvgError("SVG_UNSAFE")


def _walk(el: Element) -> None:
    """Depth-first refusal pass over the parsed tree (fail closed on first violation)."""
    if _localname(el.tag) in _FORBIDDEN_TAGS:
        raise SvgError("SVG_UNSAFE")
    _check_attrs(el)
    # <style> text can carry @import/url()/expression — scan its character data too.
    if _localname(el.tag) == "style" and el.text:
        low = el.text.lower()
        if any(tok in low for tok in _DANGER_TOKENS) or "url(" in low:
            raise SvgError("SVG_UNSAFE")
    for child in el:
        _walk(child)


def sanitize_svg(raw: bytes | str) -> str:
    """Validate an untrusted SVG and return the accepted, re-serialized markup.

    Raises `SvgError` (→ 422) on oversize, malformed/non-SVG, or any unsafe construct.
    The returned string — re-serialized from the parsed tree, not the raw bytes — is what
    the caller stores and serves.
    """
    data = raw.encode("utf-8") if isinstance(raw, str) else raw
    if len(data) > MAX_SVG_BYTES:
        raise SvgError("SVG_TOO_LARGE")
    try:
        # defusedxml: DTDs + entity expansion are refused here → XXE / billion-laughs are
        # closed before we ever look at the tree.
        root = safe_fromstring(data)
    except Exception as exc:  # ParseError, DTDForbidden, EntitiesForbidden, …
        raise SvgError("SVG_MALFORMED") from exc
    if _localname(root.tag) != "svg":
        raise SvgError("SVG_MALFORMED")
    _walk(root)
    # Re-serialize the VALIDATED tree (canonical bytes we control), not the raw input.
    return tostring(root, encoding="unicode")
