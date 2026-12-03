"""A download filename from author-controlled text (BACKLOG-0265 C-13; Orly L-5).

Moved from `routers/portability.py::_safe_slug` so the portability export and the traffic
statement CSV share one helper (one router importing another's private helper is erosion).

WHAT IT DEFENDS AGAINST. The site title is author-controlled and lands in a
`Content-Disposition` header, so it is filtered rather than quoted: a quote or a newline could
otherwise inject a header or a second directive. And it must be ASCII: `str.isalnum()` admits
`'日'`, and Starlette cannot latin-1-encode that into a header, so a site titled `日本茶` made
`POST /api/portability/export` answer 500 (L-5). Letters and digits are kept only when ASCII.
"""

from __future__ import annotations


def safe_filename_slug(value: str) -> str:
    """Lowercase ASCII letters, digits and hyphens; at most 60 characters; never empty."""
    cleaned = "".join(c if c.isascii() and c.isalnum() else "-" for c in value.lower()).strip("-")
    while "--" in cleaned:
        cleaned = cleaned.replace("--", "-")
    return cleaned[:60].strip("-") or "site"
