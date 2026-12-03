"""BACKLOG-0198 — an upload can be deleted, and only when nothing names it.

`DELETE /api/media/{id}`: the row and the bytes (renditions included) go together; refused
`MEDIA_IN_USE` with the referrers named while a page link, a hero, a thumbnail, an image
block or a site gallery points at it. Driven through the real router against a temp
`MEDIA_ROOT`, so "the bytes are gone" is a fact about a filesystem, not a mock.
"""

from __future__ import annotations

import uuid
from pathlib import Path

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.media_referrers import MediaReferrer, core_index, describe
from core.storage import LocalStorage
from models import Media, Page, SiteSettings, page_media
from routers import media as media_router


@pytest.fixture
def media_root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    storage = LocalStorage(str(tmp_path))
    monkeypatch.setattr(media_router, "get_storage", lambda: storage)
    return tmp_path


async def _seed(db_session: AsyncSession, root: Path, *, with_bytes: bool = True) -> Media:
    mid = uuid.uuid4()
    key = f"media/{mid}.png"
    row = Media(id=mid, filename="x.png", content_type="image/png", size_bytes=3, storage_key=key)
    db_session.add(row)
    await db_session.commit()
    if with_bytes:
        (root / "media").mkdir(parents=True, exist_ok=True)
        (root / key).write_bytes(b"png")
        # Two renditions the serve path would have rendered, named the way it names them.
        (root / f"{key}@400.webp").write_bytes(b"w")
        (root / f"{key}@h300q80.avif").write_bytes(b"a")
    return row


async def _exists(db_session: AsyncSession, mid: uuid.UUID) -> bool:
    return (
        await db_session.execute(select(Media.id).where(Media.id == mid))
    ).scalar_one_or_none() is not None


# --- the happy path ---------------------------------------------------------------------


@pytest.mark.asyncio
async def test_delete_removes_the_row_the_bytes_and_every_rendition(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, media_root: Path
) -> None:
    row = await _seed(db_session, media_root)
    assert len(list((media_root / "media").iterdir())) == 3
    resp = await admin_client.delete(f"/api/media/{row.id}")
    assert resp.status_code == 204, resp.text
    assert not await _exists(db_session, row.id)
    assert list((media_root / "media").iterdir()) == []
    # Gone means gone: the read is a 404, not a row with missing bytes.
    assert (await admin_client.get(f"/api/media/{row.id}.png")).status_code == 404
    # A second delete is a plain 404 (nothing to remove), never a 500.
    assert (await admin_client.delete(f"/api/media/{row.id}")).status_code == 404


@pytest.mark.asyncio
async def test_a_row_whose_bytes_are_already_gone_still_deletes(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, media_root: Path
) -> None:
    """BACKLOG-0144's row — the one a merchant most wants rid of — must not be undeletable
    because its file is missing."""
    row = await _seed(db_session, media_root, with_bytes=False)
    assert (await admin_client.delete(f"/api/media/{row.id}")).status_code == 204
    assert not await _exists(db_session, row.id)


@pytest.mark.asyncio
async def test_anonymous_cannot_delete(
    anon_client: httpx.AsyncClient, db_session: AsyncSession, media_root: Path
) -> None:
    row = await _seed(db_session, media_root)
    assert (await anon_client.delete(f"/api/media/{row.id}")).status_code == 401
    assert await _exists(db_session, row.id)


# --- every referrer refuses, and is named -------------------------------------------------


async def _refused(client: httpx.AsyncClient, mid: uuid.UUID) -> list[dict[str, object]]:
    resp = await client.delete(f"/api/media/{mid}")
    assert resp.status_code == 409, resp.text
    body = resp.json()["error"]
    assert body["code"] == "MEDIA_IN_USE"
    referrers = body["details"]["referrers"]
    assert isinstance(referrers, list) and referrers
    return list(referrers)


@pytest.mark.asyncio
async def test_a_page_link_refuses_and_names_the_page(
    admin_client: httpx.AsyncClient,
    seed_home: Page,
    db_session: AsyncSession,
    media_root: Path,
) -> None:
    row = await _seed(db_session, media_root)
    await db_session.execute(page_media.insert().values(page_id=seed_home.id, media_id=row.id))
    await db_session.commit()
    [ref] = await _refused(admin_client, row.id)
    assert ref["kind"] == "page_link"
    assert seed_home.title in str(ref["label"])
    assert ref["href"] == f"/workbench/{seed_home.slug}/media"
    # Refused means untouched: row AND bytes stay.
    assert await _exists(db_session, row.id)
    assert (media_root / row.storage_key).exists()


@pytest.mark.asyncio
async def test_hero_thumbnail_and_block_references_each_refuse(
    admin_client: httpx.AsyncClient,
    seed_home: Page,
    db_session: AsyncSession,
    media_root: Path,
) -> None:
    row = await _seed(db_session, media_root)
    seed_home.hero_media_id = str(row.id)
    seed_home.thumbnail_media_id = str(row.id).upper()  # case must not hide a reference
    seed_home.blocks = [
        {"type": "rich_text", "html": "<p>x</p>"},
        {
            "type": "gallery",
            "items": [{"media_id": str(row.id), "alt": "a"}],  # nested, not top-level
        },
    ]
    await db_session.commit()
    kinds = sorted(str(r["kind"]) for r in await _refused(admin_client, row.id))
    assert kinds == ["page_block", "page_hero", "page_thumbnail"]


@pytest.mark.asyncio
async def test_a_blockquote_background_and_a_person_image_each_refuse(
    admin_client: httpx.AsyncClient,
    seed_home: Page,
    db_session: AsyncSession,
    media_root: Path,
) -> None:
    """Orly's cold read (2026-09-22): the two pointers that are NOT spelled `media_id` — a
    blockquote's `background_media_id` inside the blocks, and the structured-data Person's
    `image_media_id` on its own column. The first cut of the walk saw neither."""
    row = await _seed(db_session, media_root)
    seed_home.blocks = [{"type": "blockquote", "quote": "x", "background_media_id": str(row.id)}]
    seed_home.structured_data = {"type": "Person", "name": "John", "image_media_id": str(row.id)}
    await db_session.commit()
    kinds = sorted(str(r["kind"]) for r in await _refused(admin_client, row.id))
    assert kinds == ["page_block", "page_structured_data"]


@pytest.mark.asyncio
async def test_a_site_gallery_refuses_and_names_the_gallery(
    admin_client: httpx.AsyncClient,
    db_session: AsyncSession,
    media_root: Path,
) -> None:
    row = await _seed(db_session, media_root)
    db_session.add(
        SiteSettings(
            id=1, galleries=[{"name": "band", "items": [{"media_id": str(row.id), "alt": "x"}]}]
        )
    )
    await db_session.commit()
    [ref] = await _refused(admin_client, row.id)
    assert ref == {
        "kind": "site_gallery",
        "label": "Gallery: band",
        "href": "/workbench/content/galleries",
    }


@pytest.mark.asyncio
async def test_a_stranger_id_is_no_referrer(db_session: AsyncSession, seed_home: Page) -> None:
    """The walk answers nothing for a media id nobody names — the delete's fast path."""
    seed_home.hero_media_id = str(uuid.uuid4())
    await db_session.commit()
    assert str(uuid.uuid4()) not in await core_index(db_session)


@pytest.mark.asyncio
async def test_in_use_is_the_same_walk_the_delete_consults(
    admin_client: httpx.AsyncClient,
    seed_home: Page,
    db_session: AsyncSession,
    media_root: Path,
) -> None:
    """The Images tab's one request: only named ids appear, each with the same referrers the
    refusal would name; an unnamed upload is ABSENT, which is what makes its Delete honest."""
    used = await _seed(db_session, media_root)
    free = await _seed(db_session, media_root)
    seed_home.hero_media_id = str(used.id)
    await db_session.commit()
    resp = await admin_client.get("/api/media/in-use")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert str(free.id) not in body
    assert body[str(used.id)] == [
        {
            "kind": "page_hero",
            "label": f"Page: {seed_home.title} — hero",
            "href": f"/workbench/{seed_home.slug}",
        }
    ]
    assert (await admin_client.delete(f"/api/media/{free.id}")).status_code == 204
    assert (await admin_client.delete(f"/api/media/{used.id}")).status_code == 409


def test_describe_is_the_wire_shape() -> None:
    assert describe([MediaReferrer("k", "l", None)]) == [{"kind": "k", "label": "l", "href": None}]
