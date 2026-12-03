"""BACKLOG-0251 / 0227 — a picture carries one alt of its own, editable after upload.

Three surfaces, one fact:

  * `PATCH /api/media/{id}` — the library's alt can be written after upload (editor tier,
    audited). Before this, upload was the only writer and a missing description was permanent.
  * the page read's `share_image_alt` — the description of the picture the page shares as
    og:image: the library alt, else the alt written where it is placed, else null.
  * export/import — the alt travels, an older export imports with it null, and an export's alt
    is re-checked before any write.
"""

from __future__ import annotations

import hashlib
import io
import uuid
from pathlib import Path
from typing import Any

import httpx
import pytest
from PIL import Image
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

import core.portability.export as export_mod
import core.portability.importer as importer_mod
from core.portability.export import CLI_OPERATOR, write_export
from core.portability.importer import ImportRefused, apply_import, verify_importable
from core.storage import LocalStorage
from models import Media, Page
from models.audit_log import AuditLog
from tests.conftest import make_role_client
from tests.test_portability_import import _minimal_export, _write_export_dir


async def _media(db: AsyncSession, alt: str | None = None) -> Media:
    mid = uuid.uuid4()
    row = Media(
        id=mid,
        filename="x.png",
        content_type="image/png",
        size_bytes=3,
        storage_key=f"media/{mid}.png",
        alt=alt,
    )
    db.add(row)
    await db.commit()
    return row


# ---- PATCH /api/media/{id} ------------------------------------------------------------------


@pytest.mark.asyncio
async def test_an_editor_writes_the_alt_after_upload_and_it_reads_back(
    admin_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    row = await _media(db_session)
    r = await admin_client.patch(f"/api/media/{row.id}", json={"alt": "  Heather speaking  "})
    assert r.status_code == 200, r.text
    assert r.json()["alt"] == "Heather speaking"
    listed = (await admin_client.get("/api/media")).json()
    assert [m["alt"] for m in listed if m["id"] == str(row.id)] == ["Heather speaking"]


@pytest.mark.asyncio
async def test_blank_clears_the_alt_to_null(
    admin_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    row = await _media(db_session, alt="old")
    r = await admin_client.patch(f"/api/media/{row.id}", json={"alt": "   "})
    assert r.status_code == 200
    assert r.json()["alt"] is None
    await db_session.refresh(row)
    assert row.alt is None


@pytest.mark.asyncio
async def test_an_alt_over_300_characters_is_refused(
    admin_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    row = await _media(db_session)
    r = await admin_client.patch(f"/api/media/{row.id}", json={"alt": "x" * 301})
    assert r.status_code == 422


@pytest.mark.asyncio
async def test_unknown_fields_and_unknown_media_are_refused(
    admin_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    row = await _media(db_session)
    r = await admin_client.patch(f"/api/media/{row.id}", json={"alt": "a", "storage_key": "x"})
    assert r.status_code == 422, "only alt is editable — a storage key is never client-set"
    r = await admin_client.patch(f"/api/media/{uuid.uuid4()}", json={"alt": "a"})
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_an_author_and_an_anonymous_caller_cannot_edit_the_library(
    anon_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    row = await _media(db_session)
    author = await make_role_client(db_session, "author", "author-alt@example.test")
    async with author:
        assert (await author.patch(f"/api/media/{row.id}", json={"alt": "a"})).status_code == 403
    async with anon_client as c:
        assert (await c.patch(f"/api/media/{row.id}", json={"alt": "a"})).status_code == 401
    await db_session.refresh(row)
    assert row.alt is None


@pytest.mark.asyncio
async def test_the_edit_is_audited_without_its_text(
    admin_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    row = await _media(db_session, alt="abc")
    await admin_client.patch(f"/api/media/{row.id}", json={"alt": "abcdef"})
    events = (
        (await db_session.execute(select(AuditLog).where(AuditLog.action == "media.update")))
        .scalars()
        .all()
    )
    assert len(events) == 1
    assert events[0].target_id == str(row.id)
    assert events[0].detail == {"alt_before_len": 3, "alt_after_len": 6}


# ---- the page read's share_image_alt --------------------------------------------------------


async def _page(db: AsyncSession, slug: str, **over: Any) -> Page:
    page = Page(slug=slug, title=f"{slug.title()} Page", status="published", **over)
    db.add(page)
    await db.commit()
    return page


@pytest.mark.asyncio
async def test_share_image_alt_is_the_library_alt_of_the_hero(
    anon_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    media = await _media(db_session, alt="A flowering hemp top")
    await _page(db_session, "hemp", hero_media_id=str(media.id))
    async with anon_client as c:
        body = (await c.get("/api/pages/hemp")).json()
    assert body["share_image_alt"] == "A flowering hemp top"


@pytest.mark.asyncio
async def test_share_image_alt_falls_back_to_the_placement_alt(
    anon_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    media = await _media(db_session)
    await _page(
        db_session,
        "placed",
        blocks=[{"type": "image", "media_id": str(media.id), "alt": "Placed description"}],
    )
    async with anon_client as c:
        body = (await c.get("/api/pages/placed")).json()
    assert body["card_media_id"] == str(media.id)
    assert body["share_image_alt"] == "Placed description"


@pytest.mark.asyncio
async def test_share_image_alt_is_null_when_nothing_describes_it(
    anon_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    media = await _media(db_session)
    await _page(db_session, "bare", thumbnail_media_id=str(media.id))
    async with anon_client as c:
        body = (await c.get("/api/pages/bare")).json()
    assert body["share_image_alt"] is None


# ---- export / import ------------------------------------------------------------------------


def _png() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (2, 2), (200, 30, 30)).save(buf, format="PNG")
    return buf.getvalue()


@pytest.fixture
def storage(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> LocalStorage:
    s = LocalStorage(str(tmp_path / "store"))
    monkeypatch.setattr(export_mod, "get_storage", lambda: s)
    monkeypatch.setattr(importer_mod, "get_storage", lambda: s)
    return s


@pytest.mark.asyncio
async def test_the_alt_survives_export_wipe_import(
    db_session: AsyncSession, tmp_path: Path, storage: LocalStorage
) -> None:
    data = _png()
    mid = uuid.uuid4()
    key = f"media/{mid}.png"
    storage.save(key, io.BytesIO(data), "image/png")
    db_session.add(
        Media(
            id=mid,
            filename="hemp.png",
            content_type="image/png",
            size_bytes=len(data),
            storage_key=key,
            alt="A flowering hemp top",
        )
    )
    await db_session.commit()

    export = await write_export(db_session, tmp_path / "out", caller_role=CLI_OPERATOR)
    assert [m["alt"] for m in export["content"]["media"]] == ["A flowering hemp top"]

    await verify_importable(db_session, export, tmp_path / "out", replace=True)
    await apply_import(db_session, export, tmp_path / "out", replace=True)
    await db_session.commit()
    back = await db_session.get(Media, mid)
    assert back is not None and back.alt == "A flowering hemp top"


def _media_row(data: bytes, **over: Any) -> dict[str, Any]:
    mid = uuid.uuid4()
    row: dict[str, Any] = {
        "id": str(mid),
        "filename": "x.png",
        "content_type": "image/png",
        "size_bytes": len(data),
        "storage_key": f"media/{mid}.png",
        "width": 2,
        "height": 2,
        "created_at": "2026-09-25T00:00:00Z",
        "sha256": hashlib.sha256(data).hexdigest(),
    }
    row.update(over)
    return row


@pytest.mark.asyncio
async def test_an_export_from_before_0251_imports_with_the_alt_null(
    db_session: AsyncSession, tmp_path: Path, storage: LocalStorage
) -> None:
    data = _png()
    row = _media_row(data)
    assert "alt" not in row
    export = _minimal_export()
    export["content"]["media"] = [row]
    src = _write_export_dir(tmp_path, export, {row["sha256"]: data})
    await verify_importable(db_session, export, src)
    await apply_import(db_session, export, src)
    await db_session.commit()
    back = await db_session.get(Media, uuid.UUID(row["id"]))
    assert back is not None and back.alt is None


@pytest.mark.asyncio
async def test_an_export_alt_over_300_is_refused_before_any_write(
    db_session: AsyncSession, tmp_path: Path, storage: LocalStorage
) -> None:
    data = _png()
    row = _media_row(data, alt="x" * 301)
    export = _minimal_export()
    export["content"]["media"] = [row]
    src = _write_export_dir(tmp_path, export, {row["sha256"]: data})
    with pytest.raises(ImportRefused) as caught:
        await verify_importable(db_session, export, src)
    assert any("alt that is not text" in r for r in caught.value.reasons)
