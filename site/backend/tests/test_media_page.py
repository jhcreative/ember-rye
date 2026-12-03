"""page_media — attach / detach / list, and the reuse semantics (feature: multi-
image per page + cross-page reuse).

These exercise the join logic directly against seeded `Media` rows (inserted via
`db_session`, the same path `seed_home` uses for the page) so the suite never
touches the storage backend — the upload endpoint's storage path is covered by
the live ClientTest smoke, not here. What matters for THIS feature is the join:
that attaching makes an image appear "on the page", detaching removes the link
but NOT the library row (reuse), and the ids are validated.
"""

from __future__ import annotations

import uuid

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from models import Media, Page
from routers.media import _slugify


async def _seed_media(db_session: AsyncSession) -> Media:
    """Insert a library image directly (no storage), mirroring how `seed_home`
    seeds a page. id is set explicitly so we can use it without a refresh (the
    SQLite/StaticPool single-transaction caveat, same as seed_home)."""
    mid = uuid.uuid4()
    m = Media(
        id=mid,
        filename="x.png",
        content_type="image/png",
        size_bytes=10,
        storage_key=f"media/{mid}.png",
    )
    db_session.add(m)
    await db_session.commit()
    return m


async def _on_page_ids(client: httpx.AsyncClient, page_id: uuid.UUID) -> list[str]:
    resp = await client.get(f"/api/media/by-page/{page_id}")
    assert resp.status_code == 200, resp.text
    return [m["id"] for m in resp.json()]


@pytest.mark.asyncio
async def test_attach_puts_image_on_page(
    admin_client: httpx.AsyncClient, seed_home: Page, db_session: AsyncSession
) -> None:
    media = await _seed_media(db_session)
    assert str(media.id) not in await _on_page_ids(admin_client, seed_home.id)

    resp = await admin_client.post(
        f"/api/media/by-page/{seed_home.id}", json={"media_id": str(media.id)}
    )
    assert resp.status_code == 201, resp.text
    assert str(media.id) in await _on_page_ids(admin_client, seed_home.id)


@pytest.mark.asyncio
async def test_detach_unlinks_but_keeps_library_row(
    admin_client: httpx.AsyncClient, seed_home: Page, db_session: AsyncSession
) -> None:
    media = await _seed_media(db_session)
    await admin_client.post(
        f"/api/media/by-page/{seed_home.id}", json={"media_id": str(media.id)}
    )

    resp = await admin_client.delete(f"/api/media/by-page/{seed_home.id}/{media.id}")
    assert resp.status_code == 204

    # Gone from the page...
    assert str(media.id) not in await _on_page_ids(admin_client, seed_home.id)
    # ...but still in the shared library (reuse — never a cascade into the library).
    lib = await admin_client.get("/api/media")
    assert str(media.id) in [m["id"] for m in lib.json()]


@pytest.mark.asyncio
async def test_attach_is_idempotent(
    admin_client: httpx.AsyncClient, seed_home: Page, db_session: AsyncSession
) -> None:
    media = await _seed_media(db_session)
    for _ in range(2):
        resp = await admin_client.post(
            f"/api/media/by-page/{seed_home.id}", json={"media_id": str(media.id)}
        )
        assert resp.status_code == 201
    ids = await _on_page_ids(admin_client, seed_home.id)
    assert ids.count(str(media.id)) == 1


@pytest.mark.asyncio
async def test_detach_missing_link_404(
    admin_client: httpx.AsyncClient, seed_home: Page, db_session: AsyncSession
) -> None:
    media = await _seed_media(db_session)  # never attached
    resp = await admin_client.delete(f"/api/media/by-page/{seed_home.id}/{media.id}")
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_attach_unknown_media_404(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    resp = await admin_client.post(
        f"/api/media/by-page/{seed_home.id}", json={"media_id": str(uuid.uuid4())}
    )
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_attach_unknown_page_404(
    admin_client: httpx.AsyncClient, seed_home: Page, db_session: AsyncSession
) -> None:
    media = await _seed_media(db_session)
    resp = await admin_client.post(
        f"/api/media/by-page/{uuid.uuid4()}", json={"media_id": str(media.id)}
    )
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_page_media_requires_admin(
    anon_client: httpx.AsyncClient, seed_home: Page
) -> None:
    assert (await anon_client.get(f"/api/media/by-page/{seed_home.id}")).status_code == 401
    assert (
        await anon_client.post(
            f"/api/media/by-page/{seed_home.id}", json={"media_id": str(uuid.uuid4())}
        )
    ).status_code == 401
    assert (
        await anon_client.delete(f"/api/media/by-page/{seed_home.id}/{uuid.uuid4()}")
    ).status_code == 401


def test_slugify_is_keyword_safe_and_traversal_proof() -> None:
    assert _slugify("Red Running Shoes!") == "red-running-shoes"
    assert _slugify("  multiple   spaces  ") == "multiple-spaces"
    # No slash, dot, or `..` can survive into a storage key.
    assert "/" not in _slugify("../../etc/passwd")
    assert "." not in _slugify("photo.final.v2.png")
    assert _slugify("../../etc/passwd") == "etc-passwd"
    # No usable characters → empty (caller falls back to a uuid-only key).
    assert _slugify("!!!") == ""
    # Capped.
    assert _slugify("a" * 100) == "a" * 60
