"""SEC-04 — the author is a display NAME, never the login email, in every context.

Defect (found during BLOG-07): `PageRead.author` / `last_edited_by` carried the operator
LOGIN EMAIL and `_to_read` returned them on the ANONYMOUS public `GET /api/pages/{slug}`
(and `/{parent}/{child}`). Every generated instance leaked its author's email to the open
web. SEC-04 removes those raw-email fields from the response model outright; the email
survives ONLY as the server-side ownership key (`Page.author`, the ADR-0027 `author`-tier
"own pages only" check), and author identity is presented through the email-free
`author_display_name` / `last_edited_by_display_name` projections.

These tests pin the two load-bearing halves:

  - AC-04.01  no `@`-bearing author/editor value on the anonymous public read (top-level
              AND child path). The raw-email fields are absent; the display-name
              projections are present and email-free.
  - AC-04.03  ownership is unaffected by the removal — an `author` still edits their own
              page and is still 403'd on another's. The email being gone from the wire
              does not weaken the server-side ownership comparison.
"""

from __future__ import annotations

import json

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from core.errors import _DEFAULT_MESSAGES
from tests.conftest import make_role_client

# A distinctive login email so a substring search over the whole response body is a
# meaningful leak probe — if any author/editor field echoed the email, this string would
# appear in the serialized JSON.
_AUTHOR_EMAIL = "leaky.author@example.test"
_EDITOR_EMAIL = "publishing.editor@example.test"


def _envelope(code: str) -> dict[str, dict[str, str]]:
    return {"error": {"code": code, "message": _DEFAULT_MESSAGES[code]}}


@pytest.mark.asyncio
async def test_public_read_never_carries_author_or_editor_email(
    db_session: AsyncSession,
    anon_client: httpx.AsyncClient,
    _override_get_session_dep: None,
) -> None:
    """AC-04.01 — anonymous top-level read: no login email anywhere; names instead."""
    author = await make_role_client(
        db_session, "author", _AUTHOR_EMAIL, first_name="Dana", last_name="Okafor"
    )
    async with author as client:
        create = await client.post(
            "/api/pages", json={"slug": "winter-tips", "title": "Winter Tips"}
        )
        assert create.status_code == 201
        # SEC-04 — the raw-email fields are gone from the response model, even for the
        # authenticated creator who owns the page (there is nowhere for the email to ride).
        assert "author" not in create.json()
        assert "last_edited_by" not in create.json()

    # A DIFFERENT, named operator publishes → they become `last_edited_by`. Proves the
    # last-editor projection resolves to a distinct person, still email-free.
    editor = await make_role_client(
        db_session, "editor", _EDITOR_EMAIL, first_name="Evan", last_name="Reed"
    )
    async with editor as client:
        pub = await client.put(
            "/api/pages/winter-tips",
            json={
                "title": "Winter Tips",
                "html": "<p>x</p>",
                "js": "",
                "scss": "",
                "content_mode": "code",
                "status": "published",
            },
        )
        assert pub.status_code == 200, pub.text

    async with anon_client as client:
        resp = await client.get("/api/pages/winter-tips")
    assert resp.status_code == 200
    body = resp.json()

    # The raw-email fields are absent from the public payload…
    assert "author" not in body
    assert "last_edited_by" not in body
    # …and NEITHER login email appears anywhere in the serialized body (the leak probe).
    raw = json.dumps(body)
    assert _AUTHOR_EMAIL not in raw
    assert _EDITOR_EMAIL not in raw
    assert "@" not in json.dumps(
        [body.get("author_display_name"), body.get("last_edited_by_display_name")]
    )
    # Identity is present as an email-free display name for the creator. The last editor's
    # name is an editor's fact and travels only on the signed-in preview read (BACKLOG-0539,
    # tests/test_last_editor_name_0539.py).
    assert body["author_display_name"] == {"first_name": "Dana", "last_name": "Okafor"}
    assert body["last_edited_by_display_name"] is None


@pytest.mark.asyncio
async def test_public_child_read_never_carries_author_email(
    db_session: AsyncSession,
    anon_client: httpx.AsyncClient,
    _override_get_session_dep: None,
) -> None:
    """AC-04.01 — the same guarantee on the `/{parent}/{child}` hierarchical read."""
    editor = await make_role_client(
        db_session, "editor", _EDITOR_EMAIL, first_name="Evan", last_name="Reed"
    )
    async with editor as client:
        parent = await client.post(
            "/api/pages", json={"slug": "guides", "title": "Guides"}
        )
        assert parent.status_code == 201
        child = await client.post(
            "/api/pages",
            json={"slug": "spring", "title": "Spring", "parent_slug": "guides"},
        )
        assert child.status_code == 201
        # Publish both so the anon child path resolves (a draft anywhere → 404).
        for path in ("guides", "guides/spring"):
            pub = await client.put(
                f"/api/pages/{path}",
                json={
                    "title": "T",
                    "html": "<p>x</p>",
                    "js": "",
                    "scss": "",
                    "content_mode": "code",
                    "status": "published",
                },
            )
            assert pub.status_code == 200, pub.text

    async with anon_client as client:
        resp = await client.get("/api/pages/guides/spring")
    assert resp.status_code == 200
    body = resp.json()
    assert "author" not in body
    assert "last_edited_by" not in body
    assert _EDITOR_EMAIL not in json.dumps(body)


@pytest.mark.asyncio
async def test_ownership_key_survives_email_removal_from_the_wire(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    """AC-04.03 — the email is off the wire, but the server-side ownership check stands.

    An `author` may still write their OWN page (the ownership key `Page.author` is intact
    on the row) and is still 403 FORBIDDEN on ANOTHER author's page — the SEC-04 change
    touched only the response projection, never the `require_page_owner` comparison.
    """
    owner = await make_role_client(db_session, "author", "owner-a@example.test")
    async with owner as client:
        create = await client.post(
            "/api/pages", json={"slug": "owned", "title": "Owned"}
        )
        assert create.status_code == 201
        assert "author" not in create.json()  # SEC-04: no email on the wire…

        # …yet the owner can still edit their own page (ownership key intact server-side).
        mine = await client.put(
            "/api/pages/owned",
            json={
                "title": "Owned v2",
                "html": "",
                "js": "",
                "scss": "",
                "content_mode": "blocks",
                "blocks": [{"type": "section"}],
            },
        )
        assert mine.status_code == 200
        assert mine.json()["title"] == "Owned v2"

    # A different author is still forbidden — ownership is unweakened by SEC-04.
    intruder = await make_role_client(db_session, "author", "owner-b@example.test")
    async with intruder as client:
        theirs = await client.put(
            "/api/pages/owned",
            json={
                "title": "Hijacked",
                "html": "",
                "js": "",
                "scss": "",
                "content_mode": "blocks",
            },
        )
        gone = await client.delete("/api/pages/owned")
    assert theirs.status_code == 403
    assert theirs.json() == _envelope("FORBIDDEN")
    assert gone.status_code == 403
