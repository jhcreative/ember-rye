"""Provider placements (core Page Tag bindings) — MOD-03 / ADR-0034.

Covers the placement join surface added in MOD-03:
  - set-reconciled `tag_ids` write + `placements` read-back;
  - reconciliation on update (add/remove);
  - unknown tag id → 422, atomic (whole write rejected, nothing created);
  - placement writes gate on require_editor;
  - cascade both directions (delete provider → join cleared; delete a CORE tag →
    the placement disappears from the read, the provider survives).

Runs in a vendored `--module providers` instance (see conftest.py run-context note):
the core `tags` table + fixtures come from the instance's top-level `tests` package,
and `models.Tag` resolves against the instance `app/` root once vendored.
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

# Core tag model (barrel export) + the module-owned placement join.
from models import Tag
from modules.providers.backend.models import provider_tags

_API = "/api/modules/providers"


@pytest.fixture
async def seed_tags(db_session: AsyncSession) -> AsyncIterator[list[Tag]]:
    """Two core Page Tags to place providers into (the picker vocab is core, not module)."""
    tags = [Tag(slug="plumbing", name="Plumbing"), Tag(slug="emergency", name="Emergency")]
    db_session.add_all(tags)
    await db_session.commit()
    for t in tags:
        await db_session.refresh(t)
    yield tags


async def test_create_with_placements_and_read_back(
    editor_client: httpx.AsyncClient, seed_tags: list[Tag]
) -> None:
    ids = [str(seed_tags[0].id), str(seed_tags[1].id)]
    async with editor_client as ed:
        resp = await ed.post(f"{_API}", json={"name": "Acme", "tag_ids": ids})
    assert resp.status_code == 201
    placements = resp.json()["placements"]
    assert {p["slug"] for p in placements} == {"plumbing", "emergency"}
    # placements carry id/slug/name (the TagRef shape MOD-05's chips render)
    assert all({"id", "slug", "name"} <= p.keys() for p in placements)


async def test_placement_set_reconciliation_on_update(
    editor_client: httpx.AsyncClient, seed_tags: list[Tag]
) -> None:
    plumbing, emergency = str(seed_tags[0].id), str(seed_tags[1].id)
    async with editor_client as ed:
        await ed.post(f"{_API}", json={"name": "Acme", "tag_ids": [plumbing, emergency]})
        # PUT the full desired set — emergency dropped.
        upd = await ed.put(f"{_API}/acme", json={"name": "Acme", "tag_ids": [plumbing]})
    assert upd.status_code == 200
    assert {p["slug"] for p in upd.json()["placements"]} == {"plumbing"}


async def test_unknown_tag_id_is_422_atomic(
    editor_client: httpx.AsyncClient, seed_tags: list[Tag]
) -> None:
    """An unknown tag id fails the WHOLE write — no provider, no partial links."""
    bogus = str(uuid.uuid4())
    async with editor_client as ed:
        resp = await ed.post(
            f"{_API}", json={"name": "Bad", "tag_ids": [str(seed_tags[0].id), bogus]}
        )
        assert resp.status_code == 422
        listing = await ed.get(f"{_API}")
    assert all(p["name"] != "Bad" for p in listing.json())


async def test_placement_write_requires_editor(
    anon_client: httpx.AsyncClient, seed_tags: list[Tag]
) -> None:
    async with anon_client as anon:
        resp = await anon.post(f"{_API}", json={"name": "X", "tag_ids": [str(seed_tags[0].id)]})
    assert resp.status_code in (401, 403)


async def test_delete_provider_clears_placement_join(
    editor_client: httpx.AsyncClient, seed_tags: list[Tag], db_session: AsyncSession
) -> None:
    async with editor_client as ed:
        await ed.post(f"{_API}", json={"name": "Acme", "tag_ids": [str(seed_tags[0].id)]})
        gone = await ed.delete(f"{_API}/acme")
    assert gone.status_code == 204
    # The explicit clear removes the join on both dialects (SQLite FKs off) — no orphan.
    count = (
        await db_session.execute(select(func.count()).select_from(provider_tags))
    ).scalar_one()
    assert count == 0


async def test_delete_core_tag_removes_placement_provider_survives(
    editor_client: httpx.AsyncClient, seed_tags: list[Tag], db_session: AsyncSession
) -> None:
    """Deleting a CORE tag drops the placement from the read; the provider stands."""
    # One `async with` for the whole test — an httpx client can't be reopened after
    # its context exits. The mid-test core-tag delete (what the core tags router would
    # do) runs on db_session inside the same block.
    async with editor_client as ed:
        await ed.post(
            f"{_API}",
            json={"name": "Acme", "tag_ids": [str(seed_tags[0].id), str(seed_tags[1].id)]},
        )
        # Delete one core tag directly (as the core tags router would).
        tag = await db_session.get(Tag, seed_tags[0].id)
        assert tag is not None
        await db_session.delete(tag)
        await db_session.commit()
        got = await ed.get(f"{_API}/acme")
    assert got.status_code == 200  # provider survives
    # The deleted tag no longer appears; the surviving placement does.
    assert {p["slug"] for p in got.json()["placements"]} == {"emergency"}
