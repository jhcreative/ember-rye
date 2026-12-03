"""Per-object page ownership — the ADR-0027 author-tier write rule, defined once.

WHAT: `require_page_owner(page, claims)` raises 403 unless `claims` may write `page`.
Editor-tier roles (`agency`/`admin`/`editor`) may write any page; an `author` may write
only a page it created.

WHY IT LIVES HERE (BACKLOG-0216): it was `routers/pages.py:_require_page_owner`, and the
page routes were its only callers. The media upload route now needs the SAME rule — an
author may upload an image only onto a page it owns — and a second copy of an
authorization rule is a privilege bug waiting to drift (the reason `core.auth` names its
role sets once, PQ-4). One definition, two routers importing it.

WHAT IT DEFENDS AGAINST: an `author` account (the lowest content tier — a guest writer, or
the RockstarPodcast pipeline's credential) writing to, or uploading onto, a page someone
else created. The ownership key is `Page.author`, the creator's login email stamped at
CREATE time and never rewritten, compared server-side to the session's `sub`. Nothing the
caller sends can move it.
"""

from __future__ import annotations

from typing import Any

from fastapi import status

from core.errors import AppError
from models import Page


def require_page_owner(page: Page, claims: dict[str, Any]) -> None:
    """403 unless `claims` may write `page` (ADR-0027).

    `agency`/`admin`/`editor` may write any page — this function is a no-op for
    them. `author` may write only a page they created (`Page.author` is stamped
    with the creator's email at CREATE time and never rewritten — see
    `routers/pages.py:create_page`). Call this AFTER resolving the page, inside every
    write route except `create_page` (nothing to own yet) and `reorder_pages` (gated
    `require_editor` instead — it touches a whole sibling group, not one page).

    Callers that admit roles OUTSIDE the four-tier set must gate them first: this
    function only narrows `author`; it does not refuse an unknown role.
    """
    if claims.get("role") == "author" and page.author != claims.get("sub"):
        raise AppError("FORBIDDEN", status=status.HTTP_403_FORBIDDEN)
