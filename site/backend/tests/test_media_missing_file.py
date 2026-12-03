"""A media row whose bytes are gone must serve 404, never 500.

This is not a theoretical state. Since the media-storage fix (2026-07-25),
`postgres-data` is a host **bind-mount** and `media-data` is a **named docker volume**,
so the two have different lifecycles. `docker compose down -v`, a volume prune, or a
restore of one and not the other leaves every media row pointing at bytes that no longer
exist. Before this guard, `FileNotFoundError` escaped `stream_stored_file` and the
instance returned **500 on every image on the site** — found on a cold local instance on
2026-07-26 via exactly that desync.

500 claims the server is broken. The server is fine; the object is absent. 404 is the
honest answer, and the operator still learns about it — `core/serving.py` logs the
missing key at WARNING.

Driven at the `serve_media` seam with a fake storage/session (the pattern in
test_media_variant_allowlist.py), so the route's own behaviour is proved without a disk
backend or a DB.
"""

from __future__ import annotations

import uuid
from io import BytesIO
from typing import cast

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

import routers.media as media_router
from core.errors import AppError


class _EmptyStorage:
    """Storage that has lost its bytes — every open() misses, as after `down -v`."""

    def open(self, key: str) -> BytesIO:
        raise FileNotFoundError(key)

    def save(self, key: str, fh: BytesIO, content_type: str) -> None:  # pragma: no cover
        raise AssertionError("serve path must not write")


class _FakeMedia:
    def __init__(self, storage_key: str, content_type: str) -> None:
        self.storage_key = storage_key
        self.content_type = content_type


class _FakeSession:
    def __init__(self, record: _FakeMedia) -> None:
        self._record = record

    async def get(self, _model: object, _id: object) -> _FakeMedia:
        return self._record

    async def commit(self) -> None:  # BACKLOG-0305: serve_media ends its read here
        return None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "w",
    [None, 900, 400],
    ids=["original", "variant-width", "crop-width"],
)
async def test_missing_bytes_serve_404_not_500(monkeypatch, w: int | None) -> None:
    """Both serve paths — the original and the `?w=` rendition — must 404.

    The variant path matters independently: on a render miss it falls back to streaming
    the ORIGINAL, so it reaches the same missing key by a different route.
    """
    media_router._variant_locks.clear()  # PQ-7 — clean key state
    mid = uuid.uuid4()
    storage = _EmptyStorage()
    record = _FakeMedia(f"media/{mid}.jpg", "image/jpeg")

    monkeypatch.setattr(media_router, "get_storage", lambda: storage)
    import core.serving as serving

    monkeypatch.setattr(serving, "get_storage", lambda: storage)

    with pytest.raises(AppError) as caught:
        await media_router.serve_media(
            filename=f"{mid}.jpg",
            w=w,
            accept="",
            session=cast(AsyncSession, _FakeSession(record)),
        )

    assert caught.value.status == 404, "a missing file must be 404, not a 500"
    assert caught.value.code == "NOT_FOUND"
