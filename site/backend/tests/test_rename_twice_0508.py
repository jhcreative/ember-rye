"""BACKLOG-0508 — a page can be renamed more than once, and a rename can be undone.

Red on v1.1.6 before the fix: RENAME-01 writes `A → B`; the redirect map refuses chains in both
directions, so renaming B again (`B → C`: a rule already points at B) or back (`B → A`: A is a
redirected old path) answered 409 REDIRECT_CONFLICT. Found by the BACKLOG-0501 e2e, whose
teardown renames the blog pillar back.

The cascade now collapses: before writing its own rules, every rule that points AT an old path
is re-pointed at the new one, and a rule that would become a self-redirect (the undo) is dropped.
The importer's bulk upsert is untouched (test_redirects.py keeps its chain refusals).
"""

from __future__ import annotations

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models.redirects import Redirect

pytestmark = pytest.mark.usefixtures("seed_home")


async def _rules(db: AsyncSession) -> dict[str, str]:
    db.expire_all()
    rows = (await db.execute(select(Redirect.old_path, Redirect.new_path))).all()
    return {old: new for old, new in rows}


async def _pillar_with_child(client: httpx.AsyncClient) -> None:
    assert (await client.post("/api/pages", json={"slug": "a", "title": "A"})).status_code == 201
    made = await client.post("/api/pages", json={"slug": "kid", "title": "Kid", "parent_slug": "a"})
    assert made.status_code == 201


async def test_a_second_rename_collapses_the_chain(
    admin_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    async with admin_client as client:
        await _pillar_with_child(client)
        assert (await client.post("/api/pages/a/rename", json={"new_slug": "b"})).status_code == 200
        second = await client.post("/api/pages/b/rename", json={"new_slug": "c"})
        assert second.status_code == 200, second.text
        resolved = await client.get("/api/redirects/resolve", params={"path": "/a/kid"})
    assert await _rules(db_session) == {
        "/a": "/c",
        "/a/kid": "/c/kid",
        "/b": "/c",
        "/b/kid": "/c/kid",
    }
    assert resolved.json()["new_path"] == "/c/kid"  # one hop, no chain


async def test_an_undo_drops_its_reversal(
    admin_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    async with admin_client as client:
        await _pillar_with_child(client)
        assert (await client.post("/api/pages/a/rename", json={"new_slug": "b"})).status_code == 200
        back = await client.post("/api/pages/b/rename", json={"new_slug": "a"})
        assert back.status_code == 200, back.text
        live = await client.get("/api/pages/a/kid?preview=1")
    assert await _rules(db_session) == {"/b": "/a", "/b/kid": "/a/kid"}
    assert live.status_code == 200


async def test_a_manual_rule_at_the_old_address_follows_the_page(
    admin_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """A rule someone wrote to the page (X → /a) keeps reaching it after the rename."""
    async with admin_client as client:
        assert (
            await client.post("/api/pages", json={"slug": "a", "title": "A"})
        ).status_code == 201
        db_session.add(Redirect(old_path="/old-a", new_path="/a"))
        await db_session.commit()
        assert (await client.post("/api/pages/a/rename", json={"new_slug": "b"})).status_code == 200
    assert await _rules(db_session) == {"/old-a": "/b", "/a": "/b"}
