"""BACKLOG-0538: public discovery never names a draft parent.

The invariant: a draft is not public, and that includes its slug. A published child under a
draft pillar is unreachable (its `/{parent}/{child}` URL 404s, and the page list omits it), so
the two other public discovery surfaces, search and the tag hub, leave it out too. Both join
the parent as published in the query itself, so the tag hub's threshold and search's
limit/offset count only rows a visitor can open.

Search is Postgres-only (tsvector), so its half skips on SQLite and runs on the Postgres
suite (`tools/postgres-suite/check.sh`). The tag hub half runs on both.
"""

from __future__ import annotations

import json
import os

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

pytestmark = pytest.mark.usefixtures("seed_home")

_ON_POSTGRES = os.environ.get("TAILOR_TEST_DATABASE_URL", "").startswith("postgresql")

_DRAFT_PILLAR = "unreleased-pillar"
_PUBLISHED_PILLAR = "open-pillar"


def _published(title: str) -> dict[str, object]:
    return {
        "title": title,
        "html": "<p>quillwort</p>",
        "js": "",
        "scss": "",
        "content_mode": "code",
        "status": "published",
    }


async def _tree(client: httpx.AsyncClient) -> None:
    """A draft pillar and a published pillar, each with one published child tagged `herbs`.

    The child pages carry one rare word in their html, so search finds both.
    """
    assert (
        await client.post("/api/tags", json={"slug": "herbs", "name": "Herbs"})
    ).status_code == 201
    for pillar in (_DRAFT_PILLAR, _PUBLISHED_PILLAR):
        made = await client.post("/api/pages", json={"slug": pillar, "title": pillar})
        assert made.status_code == 201, made.text
        child = await client.post(
            "/api/pages",
            json={
                "slug": f"{pillar}-child",
                "title": "Quillwort notes",
                "parent_slug": pillar,
                "tag_slugs": ["herbs"],
                "content_mode": "code",
            },
        )
        assert child.status_code == 201, child.text
        pub = await client.put(
            f"/api/pages/{pillar}/{pillar}-child", json=_published("Quillwort notes")
        )
        assert pub.status_code == 200, pub.text
    pillar_body = {**_published(_PUBLISHED_PILLAR), "html": "<p>pillar</p>"}
    pub = await client.put(f"/api/pages/{_PUBLISHED_PILLAR}", json=pillar_body)
    assert pub.status_code == 200, pub.text


async def test_the_tag_hub_lists_no_child_of_a_draft_parent(
    admin_client: httpx.AsyncClient, anon_client: httpx.AsyncClient
) -> None:
    async with admin_client as client:
        await _tree(client)
    async with anon_client as client:
        res = await client.get("/api/tags/herbs/pages")
    assert res.status_code == 200, res.text
    assert {p["url"] for p in res.json()["pages"]} == {
        f"/{_PUBLISHED_PILLAR}/{_PUBLISHED_PILLAR}-child"
    }
    assert _DRAFT_PILLAR not in res.text


async def test_a_tag_whose_only_pages_sit_under_a_draft_parent_has_no_hub(
    admin_client: httpx.AsyncClient, anon_client: httpx.AsyncClient
) -> None:
    """The threshold counts reachable pages only: a hub of nothing reachable is a 404."""
    async with admin_client as client:
        assert (
            await client.post("/api/tags", json={"slug": "lone", "name": "Lone"})
        ).status_code == 201
        assert (
            await client.post("/api/pages", json={"slug": "hidden", "title": "Hidden"})
        ).status_code == 201
        made = await client.post(
            "/api/pages",
            json={"slug": "leaf", "title": "Leaf", "parent_slug": "hidden", "tag_slugs": ["lone"]},
        )
        assert made.status_code == 201, made.text
        pub = await client.put(
            "/api/pages/hidden/leaf",
            json={"title": "Leaf", "html": "", "js": "", "scss": "", "status": "published"},
        )
        assert pub.status_code == 200, pub.text
    async with anon_client as client:
        res = await client.get("/api/tags/lone/pages")
    assert res.status_code == 404, res.text


async def test_the_published_count_leaves_out_children_of_a_draft_parent(
    admin_client: httpx.AsyncClient, anon_client: httpx.AsyncClient
) -> None:
    """The Tags block chip shows `published_count` and links to the hub; the count must be the
    hub's own (Cesar's review): a child under a draft parent is not counted, so no chip promises
    a hub that 404s (PQ-5)."""
    async with admin_client as client:
        await _tree(client)
    async with anon_client as client:
        res = await client.get("/api/tags")
    assert res.status_code == 200, res.text
    herbs = next(t for t in res.json() if t["slug"] == "herbs")
    assert herbs["published_count"] == 1  # the open pillar's child only


@pytest.mark.skipif(
    not _ON_POSTGRES, reason="search is Postgres full-text (tsvector); run on the Postgres suite"
)
async def test_search_returns_no_child_of_a_draft_parent(
    admin_client: httpx.AsyncClient, anon_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    # The test schema comes from the ORM (create_all), which has no search_vector: the
    # migration's column and trigger are stood in for by the same document, set directly.
    await db_session.execute(
        text("ALTER TABLE pages ADD COLUMN IF NOT EXISTS search_vector tsvector")
    )
    await db_session.commit()
    async with admin_client as client:
        await _tree(client)
    await db_session.execute(
        text(
            "UPDATE pages SET search_vector = "
            "to_tsvector('english', coalesce(title, '') || ' ' || coalesce(html, ''))"
        )
    )
    await db_session.commit()

    async with anon_client as client:
        res = await client.get("/api/search", params={"q": "quillwort"})
    assert res.status_code == 200, res.text
    urls = {r["url"] for r in res.json()}
    assert urls == {f"/{_PUBLISHED_PILLAR}/{_PUBLISHED_PILLAR}-child"}
    assert _DRAFT_PILLAR not in json.dumps(res.json())
