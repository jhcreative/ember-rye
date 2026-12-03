"""Adversarial cover for MEDIA-DIM's two untrusted-input surfaces (Orly, df04be78).

`tests/test_media_dimensions.py` proves the feature works. This file proves it does not
break when the inputs are hostile, and pins the two invariants a later change could
quietly lose:

  1. THE BACKFILL READS ARBITRARY STORED BYTES ON EVERY BOOT, from a `storage_key` that
     is only server-generated on the UPLOAD path — the portability importer and any
     direct DB write are other writers. `LocalStorage._resolve` refuses a key that
     escapes MEDIA_ROOT by raising `ValueError`, which reaches the backfill's
     `except Exception` branch. That branch is marked `# pragma: no cover` in
     `core/bootstrap.py`, so the traversal defense in this NEW caller had no test at all;
     reproduced live on the reference instance, where a row keyed
     `media/../../../../etc/passwd` (and a symlink to `/etc/passwd` planted inside
     MEDIA_ROOT) was counted `missing` and read nothing.

  2. `media_dimensions` IS ON A PUBLIC, UNAUTHENTICATED ENDPOINT. Its whole safety
     argument is that it discloses only ids `galleries` already discloses in the same
     payload. That is an invariant about SCOPE, and nothing asserted it: a future
     "just fetch the whole library, it's simpler" would turn every media id in the
     instance into publicly enumerable data.
"""

from __future__ import annotations

import uuid
from io import BytesIO
from pathlib import Path

import httpx
import pytest
from PIL import Image
from sqlalchemy.ext.asyncio import AsyncSession

from core.bootstrap import backfill_media_dimensions
from core.config import Settings, get_settings
from models import Media

pytestmark = pytest.mark.usefixtures("seed_home")


def _png(width: int, height: int) -> bytes:
    buf = BytesIO()
    Image.new("RGB", (width, height), (10, 20, 30)).save(buf, format="PNG")
    return buf.getvalue()


def _settings(media_root: Path) -> Settings:
    return get_settings().model_copy(update={"MEDIA_ROOT": str(media_root)})


async def _row(session: AsyncSession, key: str) -> Media:
    record = Media(
        id=uuid.uuid4(),
        filename=key.rsplit("/", 1)[-1] or "unnamed",
        content_type="image/png",
        size_bytes=1,
        storage_key=key,
    )
    session.add(record)
    await session.flush()
    return record


# --- 1. the backfill, over hostile storage keys ---------------------------------------

_TRAVERSAL_KEYS = [
    "media/../../../../etc/passwd",
    "../../../etc/hosts",
    "/etc/passwd",
    "",
    "media",
    "media/x\ny.png",
]


@pytest.mark.asyncio
@pytest.mark.parametrize("key", _TRAVERSAL_KEYS, ids=range(len(_TRAVERSAL_KEYS)))
async def test_backfill_refuses_a_hand_edited_storage_key_without_raising(
    db_session: AsyncSession, tmp_path: Path, key: str
) -> None:
    """A key that escapes MEDIA_ROOT must read NOTHING, leave the row NULL, be counted,
    and — above all — not propagate: this runs inside the startup lifespan, so anything
    it raises is an instance that will not start."""
    record = await _row(db_session, key)

    counts = await backfill_media_dimensions(db_session, _settings(tmp_path))

    assert counts["populated"] == 0
    assert counts["missing"] == 1
    assert record.width is None and record.height is None


@pytest.mark.asyncio
async def test_backfill_refuses_a_symlink_that_escapes_media_root(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """`_resolve` follows symlinks before comparing, so a link planted INSIDE the media
    directory cannot be used to read the host filesystem either."""
    media = tmp_path / "media"
    media.mkdir(parents=True, exist_ok=True)
    outside = tmp_path.parent / "orly-outside.txt"
    outside.write_bytes(b"secret")
    (media / "link.png").symlink_to(outside)
    record = await _row(db_session, "media/link.png")

    counts = await backfill_media_dimensions(db_session, _settings(tmp_path))

    assert counts == {"populated": 0, "missing": 1, "undecodable": 0}
    assert record.width is None


@pytest.mark.asyncio
async def test_backfill_survives_a_declared_bomb_in_storage(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """Stored bytes are not re-validated by `sniff_image` — a row's file can be anything
    the importer or an operator put there. A decompression bomb must be counted
    `undecodable`, not decoded and not raised."""
    import struct
    import zlib

    media = tmp_path / "media"
    media.mkdir(parents=True, exist_ok=True)
    bomb = bytearray(_png(1, 1))
    bomb[16:24] = struct.pack(">II", 8_000, 8_000)
    bomb[29:33] = struct.pack(">I", zlib.crc32(bytes(bomb[12:29])) & 0xFFFFFFFF)
    (media / "bomb.png").write_bytes(bytes(bomb))
    record = await _row(db_session, "media/bomb.png")

    counts = await backfill_media_dimensions(db_session, _settings(tmp_path))

    assert counts == {"populated": 0, "missing": 0, "undecodable": 1}
    assert record.width is None


@pytest.mark.asyncio
async def test_backfill_leaves_populated_rows_alone_on_a_later_boot(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """Idempotence stated as the thing that matters operationally: a second boot must not
    re-read storage for a row it already answered."""
    media = tmp_path / "media"
    media.mkdir(parents=True, exist_ok=True)
    (media / "a.png").write_bytes(_png(41, 23))
    record = await _row(db_session, "media/a.png")

    first = await backfill_media_dimensions(db_session, _settings(tmp_path))
    (media / "a.png").unlink()  # the bytes go away entirely
    second = await backfill_media_dimensions(db_session, _settings(tmp_path))

    assert first == {"populated": 1, "missing": 0, "undecodable": 0}
    assert second == {"populated": 0, "missing": 0, "undecodable": 0}
    assert (record.width, record.height) == (41, 23)


# --- 2. the public sidecar's disclosure scope -----------------------------------------


class _MemStorage:
    """In-memory storage seam — same one `test_media_dimensions.py` uses."""

    def __init__(self) -> None:
        self.blobs: dict[str, bytes] = {}

    def save(self, key: str, fh: BytesIO, content_type: str) -> None:
        self.blobs[key] = fh.read()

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
    import routers.media as media_router

    mem = _MemStorage()
    monkeypatch.setattr(media_router, "get_storage", lambda: mem)
    return mem


@pytest.mark.asyncio
async def test_public_sidecar_never_discloses_an_id_outside_galleries(
    admin_client: httpx.AsyncClient,
    anon_client: httpx.AsyncClient,
    mem_storage: _MemStorage,
) -> None:
    """THE invariant that makes this field safe on an unauthenticated endpoint. Two media
    rows exist with known dimensions; only one is placed in a gallery. The public payload
    must carry dimensions for the placed one and must not so much as name the other —
    otherwise the field becomes an enumeration oracle over the whole media library, and
    `GET /api/media/{id}` is public."""
    placed = await admin_client.post(
        "/api/media", files={"file": ("placed.png", _png(300, 90), "image/png")}
    )
    unplaced = await admin_client.post(
        "/api/media", files={"file": ("unplaced.png", _png(640, 480), "image/png")}
    )
    assert placed.status_code == 201, placed.text
    assert unplaced.status_code == 201, unplaced.text
    placed_id = placed.json()["id"]
    unplaced_id = unplaced.json()["id"]
    # The unplaced row HAS dimensions — this is not a test of "there is nothing to leak",
    # it is a test that the scope filter is what withholds them.
    assert unplaced.json()["width"] == 640

    put = await admin_client.put(
        "/api/site-settings",
        json={
            "galleries": [
                {
                    "name": "partners",
                    "layout": "logos",
                    "items": [{"media_id": placed_id, "alt": "Placed"}],
                }
            ]
        },
    )
    assert put.status_code == 200, put.text

    public = await anon_client.get("/api/site-settings")
    assert public.status_code == 200, public.text
    body = public.json()
    dims = body["media_dimensions"]

    placed_ids = {
        str(item["media_id"]) for binding in body["galleries"] for item in binding["items"]
    }
    assert dims[placed_id] == {"width": 300, "height": 90}
    assert unplaced_id not in dims
    # The general form, not just the one id: every key must be an id the SAME payload
    # already discloses.
    assert set(dims) <= placed_ids
