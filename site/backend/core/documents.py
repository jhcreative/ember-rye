"""Site documents (BACKLOG-0155) — the rules the router and the importer share.

One definition each of: what a document name may be, what counts as a PDF, where its bytes
live and what its public address is. The router enforces them on upload; the importer
enforces the SAME ones on an export, because an export is input that travels between
machines and its rows never pass through the router (the media path's lesson,
`core/portability/importer.py` `_check_media`).
"""

from __future__ import annotations

import re
import uuid

# The URL slug. Lowercase letters and digits in hyphen-separated runs: no dot, no slash, no
# `..`, so it can never steer a path or add a second extension. Mirrored by the migration's
# CHECK constraint (20260924_0055).
NAME_RE = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
NAME_MAX = 80

PDF_CONTENT_TYPE = "application/pdf"

# `documents/{uuid}.pdf` and nothing else — the importer refuses any other storage key
# before it writes a byte (LocalStorage._resolve is the second line).
STORAGE_KEY_RE = re.compile(
    r"documents/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.pdf"
)


def is_valid_name(name: str) -> bool:
    return len(name) <= NAME_MAX and NAME_RE.fullmatch(name) is not None


def name_from(raw: str) -> str:
    """A name from free text (the editor's field, or the uploaded filename): lowercased,
    every run of other characters one hyphen, a trailing `.pdf` dropped first. Empty when
    nothing usable is left — the caller refuses rather than inventing one."""
    s = raw.strip().lower()
    if s.endswith(".pdf"):
        s = s[: -len(".pdf")]
    return re.sub(r"[^a-z0-9]+", "-", s).strip("-")[:NAME_MAX].strip("-")


def is_pdf(data: bytes) -> bool:
    """The PDF magic, at offset 0. The client's declared type and filename are never read:
    the bytes decide (the media path's rule, `core.images.sniff_image`)."""
    return data.startswith(b"%PDF-")


def storage_key_for(document_id: uuid.UUID) -> str:
    return f"documents/{document_id}.pdf"


def public_path(name: str) -> str:
    """The address a page links to. Site-relative, so `core.href.safe_href` already accepts
    it and it survives a domain change."""
    return f"/api/documents/{name}.pdf"
