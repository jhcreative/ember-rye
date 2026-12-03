"""A pasted local address never rides an export to another host (BACKLOG-0215).

WHAT HAPPENED: a hand edit on a local content instance pasted
`http://localhost:8627/api/media/speaker-….jpg?w=900` into the home page's About code block.
Locally the photo loaded (the other instance on :8627 was up beside it), so every local gate
passed; the export carried the string verbatim; on the production apex the browser blocked it
(mixed content + CSP) and the photo was gone for every visitor.

WHY HERE, AND WHY BOTH ENDS OF PATH P: every copy of a site's content that reaches another
host passes through `apply_import` — a rebuild, a cutover, a production deploy. So the IMPORT
is the boundary that holds the guarantee, including for an export taken before this module
existed or patched by hand afterwards. The EXPORT applies the same rewrite too, for one reason:
the Path P gate compares the source's export with the rebuilt instance's export (deep-equal,
`tools/portability/compare_exports.py`). Rewriting on import alone would make those two differ
on exactly the strings this fixes, and fail the gate on a correct rebuild.

WHAT IS REWRITTEN, and nothing else: an absolute URL whose host is a loopback/dev address
(`localhost`, `127.0.0.1`, `0.0.0.0`, `[::1]`, any port) AND whose path starts `/api/media/`.
The rewrite drops the scheme+host+port and keeps the path and query, so it resolves against
whichever host serves the page. A media URL on a real domain is left alone (it may be a
deliberate cross-site reference), and so is a localhost URL to anything that is not media —
this module fixes the one shape that is proven broken, not every URL that looks odd.

PQ-5: every rewrite is REPORTED — where (section, row, field path) and before → after. A
content change nobody was told about is the kind of silent fix that makes the next reader
distrust the export.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

# Group 1 = the origin being dropped, group 2 = the path kept. The path stops at whitespace,
# a quote, `<`, `>`, `)` or a backslash, which is where it ends inside HTML attributes, CSS
# `url(...)` and JS string literals alike.
_DEV_HOST_MEDIA = re.compile(
    r"(https?://(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d{1,5})?)"
    r"(/api/media/[^\s\"'<>)\\]*)",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class DevHostRewrite:
    """One rewritten URL: where it was, what it was, what it is now."""

    where: str
    field: str
    before: str
    after: str

    def line(self) -> str:
        return f"{self.where} {self.field}: {self.before} → {self.after}"


def _walk(value: Any, where: str, field: str, found: list[DevHostRewrite]) -> Any:
    """Return `value` with every dev-host media URL made relative, recording each one.

    Recursive over dicts and lists because the HTML lives at arbitrary depth — a Section's
    body, a code block's `html`, a gallery caption, a site-layer alteration's CSS — and a
    list of known field names would drift the first time a block type is added, in the
    direction of missing one.
    """
    if isinstance(value, str):
        if "/api/media/" not in value:
            return value

        def _replace(m: re.Match[str]) -> str:
            found.append(DevHostRewrite(where, field, m.group(0), m.group(2)))
            return m.group(2)

        return _DEV_HOST_MEDIA.sub(_replace, value)
    if isinstance(value, dict):
        return {
            k: _walk(v, where, f"{field}.{k}" if field else str(k), found) for k, v in value.items()
        }
    if isinstance(value, list):
        return [_walk(v, where, f"{field}[{i}]", found) for i, v in enumerate(value)]
    return value


def _row_label(section: str, row: dict[str, Any]) -> str:
    ident = row.get("slug") or row.get("key") or row.get("id") or "?"
    return f"{section} '{ident}'"


# The content sections that carry authored text. Media, users, tags, redirects and the join
# tables carry identifiers and metadata, never authored HTML, and are not walked.
_AUTHORED_SECTIONS = ("pages", "alterations")


def normalize_dev_host_media(export: dict[str, Any]) -> list[DevHostRewrite]:
    """Rewrite dev-host media URLs in an export dict IN PLACE; return what was rewritten.

    Idempotent: a second pass finds nothing, so an export normalised at export time passes
    through the importer unchanged and reports zero.
    """
    found: list[DevHostRewrite] = []
    content = export.get("content") or {}
    for section in _AUTHORED_SECTIONS:
        rows = content.get(section) or []
        content[section] = [
            _walk(row, _row_label(section, row), "", found) if isinstance(row, dict) else row
            for row in rows
        ]
    if isinstance(content.get("site_settings"), dict):
        content["site_settings"] = _walk(content["site_settings"], "site_settings", "", found)
    # Module content (a product's description is HTML too). Walked whole: a module's block is
    # its own shape, and the rewrite is safe on any string by construction.
    modules = export.get("modules")
    if isinstance(modules, dict):
        for key in list(modules):
            modules[key] = _walk(modules[key], f"module '{key}'", "", found)
    return found
