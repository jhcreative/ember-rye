"""BACKLOG-0144 — a media row whose bytes are gone must SAY so, and be healable in place.

The importers dedupe against `GET /api/media/by-page/{id}` by deterministic name and used
to trust a match outright. A persisted DB plus a wiped media volume (`spinup.sh`'s
`down -v`) then produced a complete-looking site with every image 404 — the reference
sandbox served no images for six days and nothing on any surface said so.

  AC-0144.1  the per-page listing carries `bytes_present` per row — true for a stored
             upload, false for a row whose key has no bytes
  AC-0144.2  `PUT /api/media/{id}/bytes` restores bytes UNDER THE SAME ID (blocks,
             galleries, hero and card fields keep resolving) and re-records type, size and
             dimensions from the new bytes
  AC-0144.3  a row that still has its bytes answers 409 — this is a heal, not a swap
  AC-0144.4  the same gates as upload: 415 on non-image bytes; 404 on an unknown id
  AC-0144.5  storage that cannot ANSWER whether the bytes are there → 503, never an
             overwrite (unknown is not "gone")
"""

from __future__ import annotations

import uuid
from io import BytesIO

import httpx
import pytest
from PIL import Image
from sqlalchemy.ext.asyncio import AsyncSession

import routers.media as media_router
from models import Media, Page

pytestmark = pytest.mark.usefixtures("seed_home")


def _png(width: int, height: int) -> bytes:
    buf = BytesIO()
    Image.new("RGB", (width, height), (10, 20, 30)).save(buf, format="PNG")
    return buf.getvalue()


class _MemStorage:
    def __init__(self) -> None:
        self.blobs: dict[str, bytes] = {}

    def save(self, key: str, fh: BytesIO, content_type: str) -> None:
        self.blobs[key] = fh.read()

    def exists(self, key: str) -> bool:
        return key in self.blobs

    def open(self, key: str) -> BytesIO:
        if key not in self.blobs:
            raise FileNotFoundError(key)
        return BytesIO(self.blobs[key])

    def delete(self, key: str) -> None:
        self.blobs.pop(key, None)

    def url_for(self, storage_key: str) -> str:
        return f"/api/media/{storage_key}"


@pytest.fixture
def mem_storage(monkeypatch: pytest.MonkeyPatch) -> _MemStorage:
    mem = _MemStorage()
    monkeypatch.setattr(media_router, "get_storage", lambda: mem)
    return mem


async def _orphan_row(db_session: AsyncSession, name: str = "post-abc123") -> Media:
    """A row exactly as a `down -v` leaves it: complete on every field, no bytes."""
    mid = uuid.uuid4()
    m = Media(
        id=mid,
        filename=name,
        content_type="image/png",
        size_bytes=999,
        storage_key=f"media/{name}-{mid}.png",
        width=640,
        height=480,
    )
    db_session.add(m)
    await db_session.commit()
    return m


@pytest.mark.asyncio
async def test_ac_0144_1_by_page_listing_reports_bytes_present(
    admin_client: httpx.AsyncClient,
    seed_home: Page,
    db_session: AsyncSession,
    mem_storage: _MemStorage,
) -> None:
    stored = await admin_client.post(
        "/api/media",
        data={"page_id": str(seed_home.id), "name": "home-real"},
        files={"file": ("real.png", _png(40, 30), "image/png")},
    )
    assert stored.status_code == 201, stored.text
    assert stored.json()["bytes_present"] is True

    orphan = await _orphan_row(db_session, "home-orphan")
    attach = await admin_client.post(
        f"/api/media/by-page/{seed_home.id}", json={"media_id": str(orphan.id)}
    )
    assert attach.status_code == 201, attach.text

    listing = await admin_client.get(f"/api/media/by-page/{seed_home.id}")
    assert listing.status_code == 200, listing.text
    by_name = {m["filename"]: m for m in listing.json()}
    assert by_name["home-real"]["bytes_present"] is True
    assert by_name["home-orphan"]["bytes_present"] is False
    # the library listing does not pay one exists() per row — it says "not checked"
    lib = await admin_client.get("/api/media")
    assert all(m["bytes_present"] is None for m in lib.json())


@pytest.mark.asyncio
async def test_ac_0144_2_restore_heals_the_row_in_place(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, mem_storage: _MemStorage
) -> None:
    orphan = await _orphan_row(db_session)
    before_id, before_key = orphan.id, orphan.storage_key

    resp = await admin_client.put(
        f"/api/media/{before_id}/bytes",
        files={"file": ("re-encoded.png", _png(120, 80), "image/png")},
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["id"] == str(before_id)
    assert body["bytes_present"] is True
    assert (body["width"], body["height"]) == (120, 80)
    assert body["size_bytes"] == len(_png(120, 80))

    await db_session.refresh(orphan)
    # A FRESH stem (so no cached rendition keyed off the old one can survive), the same
    # trailing uuid (so the serve route still resolves it), an honest extension.
    assert orphan.storage_key != before_key
    assert orphan.storage_key.startswith("media/post-abc123-r")
    assert orphan.storage_key.endswith(f"-{before_id}.png")
    assert mem_storage.exists(orphan.storage_key)


@pytest.mark.asyncio
async def test_ac_0144_3_restore_refuses_a_row_that_has_its_bytes(
    admin_client: httpx.AsyncClient, mem_storage: _MemStorage
) -> None:
    stored = await admin_client.post(
        "/api/media", files={"file": ("a.png", _png(10, 10), "image/png")}
    )
    mid = stored.json()["id"]
    resp = await admin_client.put(
        f"/api/media/{mid}/bytes", files={"file": ("b.png", _png(20, 20), "image/png")}
    )
    assert resp.status_code == 409, resp.text
    assert resp.json()["error"]["code"] == "BYTES_PRESENT"


@pytest.mark.asyncio
async def test_ac_0144_4_restore_keeps_the_upload_gates(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, mem_storage: _MemStorage
) -> None:
    orphan = await _orphan_row(db_session)
    not_an_image = await admin_client.put(
        f"/api/media/{orphan.id}/bytes",
        files={"file": ("x.png", b"<svg onload=alert(1)/>", "image/png")},
    )
    assert not_an_image.status_code == 415, not_an_image.text
    unknown = await admin_client.put(
        f"/api/media/{uuid.uuid4()}/bytes", files={"file": ("x.png", _png(5, 5), "image/png")}
    )
    assert unknown.status_code == 404, unknown.text


class _BrokenStorage(_MemStorage):
    def exists(self, key: str) -> bool:
        raise OSError("media dir unreadable")


@pytest.mark.asyncio
async def test_ac_0144_5_unanswerable_storage_refuses_rather_than_overwrites(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    broken = _BrokenStorage()
    monkeypatch.setattr(media_router, "get_storage", lambda: broken)
    orphan = await _orphan_row(db_session)
    resp = await admin_client.put(
        f"/api/media/{orphan.id}/bytes", files={"file": ("x.png", _png(5, 5), "image/png")}
    )
    assert resp.status_code == 503, resp.text
    assert resp.json()["error"]["code"] == "STORAGE_UNAVAILABLE"
    assert broken.blobs == {}, "the guard passed and bytes were written"
