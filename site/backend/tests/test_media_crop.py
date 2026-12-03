"""D-08 — the mobile 4:5 crop serve path (`?ar=4x5&w=&fx=&fy=`) + its cache bound.

Mirrors test_media_variant_allowlist.py's fake-storage/render-spy harness. These pin
the property Orly re-confirms: the crop variant cache is bounded EXACTLY like the
downscale cache — one allowlisted aspect, a small width set, and a focal point
QUANTISED before it enters the key, so arbitrary fx/fy can never flood the cache.
"""

from __future__ import annotations

import uuid
from io import BytesIO
from typing import Any, cast

import pytest
from PIL import Image
from sqlalchemy.ext.asyncio import AsyncSession

import routers.media as media_router
from core.images import crop_to_aspect


def _jpeg(width: int, height: int) -> bytes:
    buf = BytesIO()
    Image.new("RGB", (width, height), (90, 90, 90)).save(buf, format="JPEG")
    return buf.getvalue()


class _FakeStorage:
    def __init__(self, source_key: str, source_bytes: bytes) -> None:
        self._blobs: dict[str, bytes] = {source_key: source_bytes}

    def open(self, key: str) -> BytesIO:
        if key not in self._blobs:
            raise FileNotFoundError(key)
        return BytesIO(self._blobs[key])

    def save(self, key: str, fh: BytesIO, content_type: str) -> None:
        self._blobs[key] = fh.read()

    # The focal-crop budget (BACKLOG-0534) lists and evicts; insertion order stands in for age.
    def renditions(self, key: str) -> list[tuple[str, float]]:
        return [(k, float(i)) for i, k in enumerate(self._blobs) if k.startswith(f"{key}@")]

    def delete(self, key: str) -> None:
        self._blobs.pop(key, None)


class _FakeMedia:
    def __init__(self, storage_key: str, content_type: str) -> None:
        self.storage_key = storage_key
        self.content_type = content_type


class _FakeSession:
    def __init__(self, record: _FakeMedia | None) -> None:
        self._record = record

    async def get(self, _model: object, _id: object) -> _FakeMedia | None:
        return self._record

    async def commit(self) -> None:  # BACKLOG-0305: serve_media ends its read here
        return None


async def _serve(
    monkeypatch: pytest.MonkeyPatch,
    *,
    source: bytes,
    ar: str | None,
    w: int | None,
    fx: float | None,
    fy: float | None,
    spy: dict[str, int],
    storage: Any = None,
    accept: str = "",
) -> tuple[Any, Any, str]:
    media_router._variant_locks.clear()
    mid = uuid.uuid4()
    source_key = f"media/{mid}.jpg"
    storage = storage or _FakeStorage(source_key, source)
    record = _FakeMedia(source_key, "image/jpeg")
    monkeypatch.setattr(media_router, "get_storage", lambda: storage)
    import core.serving as serving

    monkeypatch.setattr(serving, "get_storage", lambda: storage)

    real_crop = crop_to_aspect

    def _spy_crop(*args, **kwargs):
        spy["n"] += 1
        return real_crop(*args, **kwargs)

    monkeypatch.setattr(media_router, "crop_to_aspect", _spy_crop)
    resp = await media_router.serve_media(
        filename=f"{mid}.jpg",
        w=w,
        ar=ar,
        fx=fx,
        fy=fy,
        accept=accept,
        session=cast(AsyncSession, _FakeSession(record)),
    )
    return resp, storage, source_key


@pytest.mark.asyncio
@pytest.mark.parametrize("ar", ["4x5", "3x2", "4x3", "1x1", "16x9"])
@pytest.mark.parametrize("width", [400, 900])
async def test_allowlisted_crop_renders_webp(monkeypatch, ar: str, width: int) -> None:
    """All three allowlisted aspects (4x5 og:image/hero-mobile portrait, 3x2 body
    landscape, 4x3 pillar-card landscape) render a cropped webp at each allowlisted
    width."""
    spy = {"n": 0}
    resp, _, _ = await _serve(
        monkeypatch, source=_jpeg(1600, 1000), ar=ar, w=width, fx=0.5, fy=0.5, spy=spy
    )
    assert spy["n"] == 1
    assert resp.media_type == "image/webp"


@pytest.mark.asyncio
async def test_body_crop_is_landscape_three_by_two(monkeypatch) -> None:
    """The 3x2 body crop actually produces a 3:2 landscape rendition (the token maps to
    the right aspect end-to-end), decoded from the served bytes."""
    mid = uuid.uuid4()
    source_key = f"media/{mid}.jpg"
    storage = _FakeStorage(source_key, _jpeg(1600, 1000))
    record = _FakeMedia(source_key, "image/jpeg")
    import core.serving as serving

    media_router._variant_locks.clear()
    monkeypatch.setattr(media_router, "get_storage", lambda: storage)
    monkeypatch.setattr(serving, "get_storage", lambda: storage)
    await media_router.serve_media(
        filename=f"{mid}.jpg", w=900, ar="3x2", fx=0.5, fy=0.5,
        accept="",
        session=cast(AsyncSession, _FakeSession(record)),
    )
    crop_key = f"{source_key}@900-3x2-0.5-0.5.webp"
    cropped = Image.open(storage.open(crop_key))
    # 3:2 within rounding (crop then downscale to width 900 → 900×600).
    assert abs(cropped.width / cropped.height - 3 / 2) < 0.02


@pytest.mark.asyncio
async def test_card_crop_is_landscape_four_by_three(monkeypatch) -> None:
    """The 4x3 pillar-card crop actually produces a 4:3 rendition end-to-end — the same
    proof test_body_crop_is_landscape_three_by_two gives 3x2, so a future edit to the
    crop math can't silently ship the wrong shape behind a passing allowlist check."""
    mid = uuid.uuid4()
    source_key = f"media/{mid}.jpg"
    storage = _FakeStorage(source_key, _jpeg(1600, 1000))
    record = _FakeMedia(source_key, "image/jpeg")
    import core.serving as serving

    media_router._variant_locks.clear()
    monkeypatch.setattr(media_router, "get_storage", lambda: storage)
    monkeypatch.setattr(serving, "get_storage", lambda: storage)
    await media_router.serve_media(
        filename=f"{mid}.jpg", w=900, ar="4x3", fx=0.5, fy=0.5,
        accept="",
        session=cast(AsyncSession, _FakeSession(record)),
    )
    crop_key = f"{source_key}@900-4x3-0.5-0.5.webp"
    cropped = Image.open(storage.open(crop_key))
    # 4:3 within rounding (crop then downscale to width 900 → 900×675).
    assert abs(cropped.width / cropped.height - 4 / 3) < 0.02


@pytest.mark.asyncio
@pytest.mark.parametrize("width", [600, 300, 1000])
async def test_non_crop_width_never_crops(monkeypatch, width: int) -> None:
    """A width outside CROP_VARIANT_WIDTHS never enters the crop path (no crop render)."""
    spy = {"n": 0}
    await _serve(
        monkeypatch, source=_jpeg(1600, 1000), ar="4x5", w=width, fx=0.5, fy=0.5, spy=spy
    )
    assert spy["n"] == 0


@pytest.mark.asyncio
async def test_non_allowlisted_aspect_never_crops(monkeypatch) -> None:
    spy = {"n": 0}
    await _serve(
        monkeypatch, source=_jpeg(1600, 1000), ar="9x16", w=400, fx=0.5, fy=0.5, spy=spy
    )
    assert spy["n"] == 0


@pytest.mark.asyncio
async def test_focal_quantization_collapses_nearby_values(monkeypatch) -> None:
    """The cache-flood bound: fx values within one grid step share ONE variant key, so
    the second request is a cache hit (no second render). Far-apart values render anew."""
    mid = uuid.uuid4()
    source_key = f"media/{mid}.jpg"
    storage = _FakeStorage(source_key, _jpeg(1600, 1000))
    record = _FakeMedia(source_key, "image/jpeg")

    import core.serving as serving

    monkeypatch.setattr(media_router, "get_storage", lambda: storage)
    monkeypatch.setattr(serving, "get_storage", lambda: storage)
    spy = {"n": 0}
    real_crop = crop_to_aspect

    def _spy_crop(*a, **k):
        spy["n"] += 1
        return real_crop(*a, **k)

    monkeypatch.setattr(media_router, "crop_to_aspect", _spy_crop)

    async def hit(fx: float) -> None:
        media_router._variant_locks.clear()
        await media_router.serve_media(
            filename=f"{mid}.jpg", w=400, ar="4x5", fx=fx, fy=0.5,
            accept="",
        session=cast(AsyncSession, _FakeSession(record)),
        )

    await hit(0.52)  # → quantised 0.5 : render #1
    await hit(0.54)  # → quantised 0.5 : SAME key, cache hit, no render
    assert spy["n"] == 1
    await hit(0.61)  # → quantised 0.6 : a new key, render #2
    assert spy["n"] == 2
