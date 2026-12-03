"""Tests for ADR-0027's page-ownership enforcement — the `author`-tier carve-out.

`agency`/`admin`/`editor` may write any page (gated `require_editor` for the
one route that isn't page-scoped — `PUT /order` — and `require_user` +
`require_page_owner`'s no-op for everyone else). `author` may write only
pages they created. Covers create, update, delete, list-scoping, and the
reorder-route's editor-tier exception.
"""

from __future__ import annotations

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from core.errors import _DEFAULT_MESSAGES
from tests.conftest import make_role_client


def _envelope(code: str) -> dict[str, object]:
    return {"error": {"code": code, "message": _DEFAULT_MESSAGES[code]}}


@pytest.mark.asyncio
async def test_author_can_crud_their_own_page(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    author_client = await make_role_client(db_session, "author", "author-owner@example.test")
    async with author_client as client:
        create = await client.post("/api/pages", json={"slug": "own-page", "title": "Mine"})
        assert create.status_code == 201
        # SEC-04 — the creator's login email is the ownership key, held server-side; it is
        # NOT echoed in the response. That the author can then update/delete this very page
        # below (and another author is 403'd, next test) is what proves ownership survives
        # the email's removal from the wire.
        assert "author" not in create.json()

        get_resp = await client.get("/api/pages/own-page?preview=1")  # draft read → preview (D-03)
        assert get_resp.status_code == 200

        # SEC-01: this update used to send `html: "<p>x</p>"` + `content_mode:
        # "code"` and assert 200 — i.e. it asserted the escalation defect as a
        # feature (an `author` writing raw code that the renderer later hands our
        # CSP nonce). An `author`'s surface is Blocks mode, so that is what the
        # ownership contract is exercised through now. The raw-code tiers get their
        # own truth table in tests/test_pages_content_privilege.py.
        update = await client.put(
            "/api/pages/own-page",
            json={
                "title": "Mine v2",
                "html": "",
                "js": "",
                "scss": "",
                "content_mode": "blocks",
                "blocks": [{"type": "section"}],
            },
        )
        assert update.status_code == 200
        assert update.json()["title"] == "Mine v2"

        delete = await client.delete("/api/pages/own-page")
        assert delete.status_code == 204


@pytest.mark.asyncio
async def test_author_cannot_write_another_authors_page(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    author_a = await make_role_client(db_session, "author", "author-a@example.test")
    async with author_a as client:
        create = await client.post("/api/pages", json={"slug": "as-page", "title": "Author A's"})
        assert create.status_code == 201

    author_b = await make_role_client(db_session, "author", "author-b@example.test")
    async with author_b as client:
        # SEC-01: the payload is deliberately CLEAN (empty buffers, Blocks mode) so
        # that OWNERSHIP is the only rule under test. The old version sent raw html
        # + content_mode='code', which now trips the raw-code gate first and answers
        # CONTENT_PRIVILEGE — masking the ownership check this test exists to prove.
        # Both are 403, but a test that can pass for the wrong reason isn't a test.
        update = await client.put(
            "/api/pages/as-page",
            json={
                "title": "Hijacked",
                "html": "",
                "js": "",
                "scss": "",
                "content_mode": "blocks",
            },
        )
        delete = await client.delete("/api/pages/as-page")

    assert update.status_code == 403
    assert update.json() == _envelope("FORBIDDEN")
    assert delete.status_code == 403


@pytest.mark.asyncio
async def test_author_list_is_scoped_to_own_pages(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    author_a = await make_role_client(db_session, "author", "list-author-a@example.test")
    async with author_a as client:
        await client.post("/api/pages", json={"slug": "list-page-a", "title": "A's page"})

    author_b = await make_role_client(db_session, "author", "list-author-b@example.test")
    async with author_b as client:
        await client.post("/api/pages", json={"slug": "list-page-b", "title": "B's page"})
        listing = await client.get("/api/pages")

    slugs = {item["slug"] for item in listing.json()}
    assert "list-page-b" in slugs
    assert "list-page-a" not in slugs


@pytest.mark.asyncio
async def test_editor_admin_agency_can_write_any_page(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    author_client = await make_role_client(db_session, "author", "owner-for-others@example.test")
    async with author_client as client:
        await client.post("/api/pages", json={"slug": "shared-target", "title": "Original"})

    for role in ("editor", "admin", "agency"):
        client = await make_role_client(db_session, role, f"{role}-writer@example.test")
        async with client:
            update = await client.put(
                "/api/pages/shared-target",
                json={
                    "title": f"Edited by {role}",
                    "html": "<p>x</p>",
                    "js": "",
                    "scss": "",
                    "content_mode": "code",
                },
            )
        assert update.status_code == 200, f"role={role} should be able to edit any page"


@pytest.mark.asyncio
async def test_reorder_requires_editor_tier_not_author(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    author_client = await make_role_client(db_session, "author", "reorder-author@example.test")
    async with author_client as client:
        author_resp = await client.put("/api/pages/order", json={"parent_slug": None, "order": []})
    assert author_resp.status_code == 403

    editor_client = await make_role_client(db_session, "editor", "reorder-editor@example.test")
    async with editor_client as client:
        editor_resp = await client.put("/api/pages/order", json={"parent_slug": None, "order": []})
    assert editor_resp.status_code != 403
