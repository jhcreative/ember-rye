"""BACKLOG-0441 — setting or changing a Signup block's own list needs the editor role.

Orly (v1.1.1 reviews, Medium-2): `list_ref` (BACKLOG-0429) shipped settable by any role that may
edit a page, so an `author` could point a public signup form at any list the site's provider key
reaches. The gate is on CHANGE, judged against the STORED page: an author may keep, move or
remove a signup block that already carries a list, and may clear a block back to the site's list,
but may not introduce a list value the page does not already store. An editor may.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from typing import Any

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from tests.conftest import make_role_client

_SECTION: dict[str, Any] = {"type": "section"}


def _signup(list_ref: str | None = None, title: str = "Get the catalog") -> dict[str, Any]:
    block: dict[str, Any] = {"type": "signup", "title": title}
    if list_ref is not None:
        block["list_ref"] = list_ref
    return block


def _body(*blocks: dict[str, Any]) -> dict[str, Any]:
    return {
        "title": "Wholesale",
        "html": "",
        "js": "",
        "scss": "",
        "content_mode": "blocks",
        "blocks": list(blocks),
    }


async def _stored_lists(client: Any, slug: str) -> list[str | None]:
    read = (await client.get(f"/api/pages/{slug}?preview=1")).json()
    return [b.get("list_ref") for b in read["blocks"] if b["type"] == "signup"]


@pytest.fixture
async def page_with_a_list(
    db_session: AsyncSession, _override_get_session_dep: None
) -> AsyncIterator[tuple[Any, Any]]:
    """An author's page whose signup block an editor pointed at the wholesale list."""
    author = await make_role_client(db_session, "author", "author-0441@example.test")
    editor = await make_role_client(db_session, "editor", "editor-0441@example.test")
    async with author as a, editor as e:
        assert (
            await a.post("/api/pages", json={"slug": "wholesale", "title": "Wholesale"})
        ).status_code == 201
        resp = await e.put("/api/pages/wholesale", json=_body(_SECTION, _signup("wholesale01")))
        assert resp.status_code == 200, resp.text
        yield a, e


@pytest.mark.asyncio
async def test_author_sets_a_list_on_a_new_signup_block_is_refused(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    author = await make_role_client(db_session, "author", "setter-0441@example.test")
    async with author as a:
        assert (
            await a.post("/api/pages", json={"slug": "news", "title": "News"})
        ).status_code == 201
        # A signup with no list of its own is ordinary author work (the site's list).
        plain = await a.put("/api/pages/news", json=_body(_signup()))
        assert plain.status_code == 200, plain.text
        forged = await a.put("/api/pages/news", json=_body(_signup("attacker99")))
        assert forged.status_code == 403
        assert forged.json()["error"]["code"] == "CONTENT_PRIVILEGE"
        assert await _stored_lists(a, "news") == [None]


@pytest.mark.asyncio
async def test_author_changes_the_list_is_refused(page_with_a_list: tuple[Any, Any]) -> None:
    a, _ = page_with_a_list
    changed = await a.put("/api/pages/wholesale", json=_body(_SECTION, _signup("attacker99")))
    assert changed.status_code == 403
    assert changed.json()["error"]["code"] == "CONTENT_PRIVILEGE"
    # A case change is a change: the gate compares the value stored, byte for byte.
    recased = await a.put("/api/pages/wholesale", json=_body(_SECTION, _signup("WHOLESALE01")))
    assert recased.status_code == 403
    # A second block carrying a new list beside the kept one is refused too.
    added = await a.put(
        "/api/pages/wholesale",
        json=_body(_SECTION, _signup("wholesale01"), _signup("attacker99")),
    )
    assert added.status_code == 403
    assert await _stored_lists(a, "wholesale") == ["wholesale01"]


@pytest.mark.asyncio
async def test_author_keeps_the_list_and_edits_the_copy(page_with_a_list: tuple[Any, Any]) -> None:
    a, _ = page_with_a_list
    kept = await a.put(
        "/api/pages/wholesale",
        json=_body(_SECTION, _signup("  wholesale01 ", title="Get the 2026 catalog")),
    )
    assert kept.status_code == 200, kept.text
    assert await _stored_lists(a, "wholesale") == ["wholesale01"]


@pytest.mark.asyncio
async def test_author_moves_the_block(page_with_a_list: tuple[Any, Any]) -> None:
    a, _ = page_with_a_list
    moved = await a.put("/api/pages/wholesale", json=_body(_signup("wholesale01"), _SECTION))
    assert moved.status_code == 200, moved.text
    read = (await a.get("/api/pages/wholesale?preview=1")).json()
    assert read["blocks"][0] == {**_signup("wholesale01"), **read["blocks"][0]}
    assert read["blocks"][0]["list_ref"] == "wholesale01"


@pytest.mark.asyncio
async def test_author_removes_the_block_or_clears_its_list(
    page_with_a_list: tuple[Any, Any],
) -> None:
    a, _ = page_with_a_list
    cleared = await a.put("/api/pages/wholesale", json=_body(_SECTION, _signup("")))
    assert cleared.status_code == 200, cleared.text
    assert await _stored_lists(a, "wholesale") == [None]
    removed = await a.put("/api/pages/wholesale", json=_body(_SECTION))
    assert removed.status_code == 200, removed.text
    assert await _stored_lists(a, "wholesale") == []
    # Removed is removed: putting the list back is setting it again.
    restored = await a.put("/api/pages/wholesale", json=_body(_SECTION, _signup("wholesale01")))
    assert restored.status_code == 403


@pytest.mark.asyncio
async def test_author_copies_the_block_within_the_page(page_with_a_list: tuple[Any, Any]) -> None:
    """A second block on a list this page already stores names no new destination."""
    a, _ = page_with_a_list
    copied = await a.put(
        "/api/pages/wholesale",
        json=_body(_signup("wholesale01"), _SECTION, _signup("wholesale01")),
    )
    assert copied.status_code == 200, copied.text
    assert await _stored_lists(a, "wholesale") == ["wholesale01", "wholesale01"]


@pytest.mark.asyncio
async def test_a_save_without_blocks_leaves_the_list_alone(
    page_with_a_list: tuple[Any, Any],
) -> None:
    a, _ = page_with_a_list
    resp = await a.put(
        "/api/pages/wholesale",
        json={"title": "Wholesale v2", "html": "", "js": "", "scss": ""},
    )
    assert resp.status_code == 200, resp.text
    assert await _stored_lists(a, "wholesale") == ["wholesale01"]


@pytest.mark.asyncio
async def test_editor_sets_and_changes_a_list(page_with_a_list: tuple[Any, Any]) -> None:
    _, e = page_with_a_list
    changed = await e.put("/api/pages/wholesale", json=_body(_SECTION, _signup("newsletter7")))
    assert changed.status_code == 200, changed.text
    added = await e.put(
        "/api/pages/wholesale",
        json=_body(_SECTION, _signup("newsletter7"), _signup("retail-02")),
    )
    assert added.status_code == 200, added.text
    assert await _stored_lists(e, "wholesale") == ["newsletter7", "retail-02"]


@pytest.mark.asyncio
@pytest.mark.parametrize("role", ["admin", "agency"])
async def test_every_tier_above_editor_may_set_a_list(
    db_session: AsyncSession, _override_get_session_dep: None, role: str
) -> None:
    client = await make_role_client(db_session, role, f"{role}-0441@example.test")
    async with client as c:
        assert (
            await c.post("/api/pages", json={"slug": "lists", "title": "Lists"})
        ).status_code == 201
        resp = await c.put("/api/pages/lists", json=_body(_signup("abc123")))
        assert resp.status_code == 200, resp.text
