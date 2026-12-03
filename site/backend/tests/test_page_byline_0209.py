"""BACKLOG-0209 — a page's public byline is never the operator account's personal name.

The hemp post on rockstarblends.com was bylined "John Hiemstra" (visibly and in
`BlogPosting.author`) because the JHC operator account created it, and the byline was the
creator's display name. These pin the separation the fix makes:

  - the OWNER (`Page.author`, ADR-0027's ownership key and 0216's upload gate) is untouched;
  - the BYLINE resolves: explicit `byline` → a client-side writer's own name → the site's
    `default_byline` → nothing (the Organization fallback) — never an operator's name;
  - changing a byline is editor-tier; an author's round trip of the stored value is not.
"""

from __future__ import annotations

from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page
from tests.conftest import make_role_client

_BLOCKS_BODY: dict[str, Any] = {
    "html": "",
    "js": "",
    "scss": "",
    "content_mode": "blocks",
    "blocks": [{"type": "section"}],
}


def _name(read: dict[str, Any]) -> str | None:
    parts = read.get("author_display_name")
    if parts is None:
        return None
    return " ".join(p for p in (parts.get("first_name"), parts.get("last_name")) if p) or None


@pytest.mark.asyncio
async def test_an_operator_created_page_never_carries_the_operators_name(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    operator = await make_role_client(
        db_session, "agency", "operator-0209@example.test", first_name="John", last_name="Hiemstra"
    )
    async with operator as client:
        assert (
            await client.post("/api/pages", json={"slug": "hemp", "title": "Hemp"})
        ).status_code == 201
        read = (await client.get("/api/pages/hemp?preview=1")).json()
        # No site default yet → nothing (the Organization fallback), NOT "John Hiemstra".
        assert _name(read) is None
        assert read["byline"] is None

        # The site's default byline is what an operator-owned page resolves to.
        put = await client.put(
            "/api/site-settings", json={"default_byline": "Heather Reilly Hiemstra"}
        )
        assert put.status_code == 200
        assert put.json()["default_byline"] == "Heather Reilly Hiemstra"
        read = (await client.get("/api/pages/hemp?preview=1")).json()
        assert _name(read) == "Heather Reilly Hiemstra"
        # The split is lossless: first/last join back to exactly the stored name.
        assert read["author_display_name"] == {
            "first_name": "Heather Reilly",
            "last_name": "Hiemstra",
        }


@pytest.mark.asyncio
async def test_a_client_writers_own_posts_keep_their_own_name(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    """The podcast pipeline account (author, 'Heather Reilly Hiemstra') — 0216's note."""
    operator = await make_role_client(db_session, "agency", "op-b@example.test")
    async with operator as client:
        await client.put("/api/site-settings", json={"default_byline": "Rockstar Editorial"})
    pipeline = await make_role_client(
        db_session,
        "author",
        "pipeline@example.test",
        first_name="Heather Reilly",
        last_name="Hiemstra",
    )
    async with pipeline as client:
        assert (
            await client.post("/api/pages", json={"slug": "ep-30", "title": "E30"})
        ).status_code == 201
        read = (await client.get("/api/pages/ep-30?preview=1")).json()
        assert _name(read) == "Heather Reilly Hiemstra"  # not the site default


@pytest.mark.asyncio
async def test_an_editor_sets_a_byline_and_ownership_does_not_move(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    owner = await make_role_client(db_session, "author", "owner-0209@example.test")
    editor = await make_role_client(db_session, "editor", "editor-0209@example.test")
    async with owner as owner_c, editor as editor_c:
        assert (
            await owner_c.post("/api/pages", json={"slug": "owned", "title": "Owned"})
        ).status_code == 201
        resp = await editor_c.put(
            "/api/pages/owned",
            json={"title": "Owned", "byline": "  Dr.   Joe   Smith ", **_BLOCKS_BODY},
        )
        assert resp.status_code == 200
        assert resp.json()["byline"] == "Dr. Joe Smith"  # whitespace collapsed
        assert _name(resp.json()) == "Dr. Joe Smith"

        # The OWNER is unchanged — the 0216 ownership key must never follow the byline.
        owner_email = (
            await db_session.execute(select(Page.author).where(Page.slug == "owned"))
        ).scalar_one()
        assert owner_email == "owner-0209@example.test"

        # A blank byline clears it; the page falls back to the owner's own name.
        resp = await editor_c.put(
            "/api/pages/owned", json={"title": "Owned", "byline": "   ", **_BLOCKS_BODY}
        )
        assert resp.status_code == 200
        assert resp.json()["byline"] is None
        assert _name(resp.json()) == "Test User"


@pytest.mark.asyncio
async def test_an_author_cannot_change_a_byline_but_may_round_trip_it(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    author = await make_role_client(db_session, "author", "writer-0209@example.test")
    editor = await make_role_client(db_session, "editor", "ed-0209b@example.test")
    async with author as client, editor as editor_c:
        assert (
            await client.post("/api/pages", json={"slug": "mine", "title": "Mine"})
        ).status_code == 201
        set_resp = await editor_c.put(
            "/api/pages/mine", json={"title": "Mine", "byline": "Guest Writer", **_BLOCKS_BODY}
        )
        assert set_resp.status_code == 200

        # Impersonation refused: an author does not choose the name it is published under.
        forged = await client.put(
            "/api/pages/mine",
            json={"title": "Mine", "byline": "Heather Reilly Hiemstra", **_BLOCKS_BODY},
        )
        assert forged.status_code == 403
        assert forged.json()["error"]["code"] == "CONTENT_PRIVILEGE"
        cleared = await client.put(
            "/api/pages/mine", json={"title": "Mine", "byline": None, **_BLOCKS_BODY}
        )
        assert cleared.status_code == 403
        # A GET → PUT round trip that carries the stored value back is not a change.
        same = await client.put(
            "/api/pages/mine", json={"title": "Mine v2", "byline": "Guest Writer", **_BLOCKS_BODY}
        )
        assert same.status_code == 200
        # And a save that omits the field leaves it alone.
        omitted = await client.put("/api/pages/mine", json={"title": "Mine v3", **_BLOCKS_BODY})
        assert omitted.status_code == 200
        assert omitted.json()["byline"] == "Guest Writer"


@pytest.mark.asyncio
async def test_the_public_read_never_carries_an_email(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    """SEC-04 / Orly B-5 still hold on every resolution branch — no email in the body."""
    operator = await make_role_client(db_session, "agency", "leakcheck@example.test")
    async with operator as client:
        await client.post("/api/pages", json={"slug": "leak", "title": "Leak"})
        await client.put("/api/site-settings", json={"default_byline": "Site Default"})
        body = (await client.get("/api/pages/leak?preview=1")).text
        assert "leakcheck@example.test" not in body


@pytest.mark.asyncio
async def test_create_does_not_take_a_byline_at_all(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    """Orly O-3 (0209): create admits any role, so a byline on CREATE would be the gate's
    side door. `PageCreate` has no such field; an extra key is dropped, never stored."""
    author = await make_role_client(db_session, "author", "sidedoor@example.test")
    async with author as client:
        created = await client.post(
            "/api/pages",
            json={"slug": "side", "title": "Side", "byline": "Heather Reilly Hiemstra"},
        )
        assert created.status_code == 201
        assert created.json()["byline"] is None
        assert _name(created.json()) == "Test User"
