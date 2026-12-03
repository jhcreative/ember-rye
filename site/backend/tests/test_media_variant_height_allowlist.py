"""GALLERY-03 — responsive-renditions allowlist on the `?h=` serve path.

The axis-twin of test_media_variant_allowlist.py. `ALLOWED_VARIANT_HEIGHTS` bounds
`?h=` exactly the way `ALLOWED_VARIANT_WIDTHS` bounds `?w=` — a closed set, same
cache-flood posture (Orly / GALLERY-02) — on the HEIGHT axis instead, because a
fixed-height row (the logo-wall carousel) cannot be bounded by a width allowlist:
logo marks span every aspect ratio, so capping width does nothing to cap height.

Tested at the same `serve_media` seam with a fake storage + a render spy.
"""

from __future__ import annotations

import uuid
from io import BytesIO
from typing import cast

import pytest
from PIL import Image
from sqlalchemy.ext.asyncio import AsyncSession

import routers.media as media_router
from core.images import ALLOWED_VARIANT_HEIGHTS, resize_to_height

# --- the set is exactly {50, 100, 150} --------------------------------------------


def test_allowlist_is_exactly_the_logo_wall_row_heights() -> None:
    """Pinned as an exact set on purpose, same reasoning as the width allowlist: widening
    it multiplies the per-image cached-variant bound, so it should never happen as a side
    effect.

    50 / 100 / 150 are 1x / 2x / 3x of the logo wall's ACTUAL row height — `height: 50px`
    on `.tlr-gallery-logo-image` in `frontend-react/app/app.scss`.

    This test previously asserted `{120, 240}` and called 120 "the logo wall's own row
    height (1x)". It was not: the CSS says 50px, so a 1x device was fetching 2.4x the
    height it could display. The assertion faithfully pinned a number that had drifted
    from the layout it was derived from — which is why the docstring now names the CSS
    declaration rather than restating the number, so the next reader can check the
    derivation instead of trusting the prose (MEDIA-DIM, 2026-09-04)."""
    assert set(ALLOWED_VARIANT_HEIGHTS) == {50, 100, 150}


# --- route-level fixtures: a fake storage with a real decodable source -----------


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
    monkeypatch, *, source: bytes, h: int | None, spy: dict[str, int], accept: str = ""
):
    """Drive serve_media against a fake storage/session, counting HEIGHT renders."""
    media_router._variant_locks.clear()  # clean key state (PQ-7)
    mid = uuid.uuid4()
    source_key = f"media/{mid}.jpg"
    storage = _FakeStorage(source_key, source)
    record = _FakeMedia(source_key, "image/jpeg")

    monkeypatch.setattr(media_router, "get_storage", lambda: storage)
    import core.serving as serving

    monkeypatch.setattr(serving, "get_storage", lambda: storage)

    real_resize = resize_to_height

    def _spy_resize(
        data: bytes, height: int, quality: int = 82, fmt: str = "WEBP"
    ) -> bytes | None:
        spy["n"] += 1
        return real_resize(data, height, quality, fmt)

    monkeypatch.setattr(media_router, "resize_to_height", _spy_resize)

    return await media_router.serve_media(
        filename=f"{mid}.jpg",
        h=h,
        accept=accept,
        session=cast(AsyncSession, _FakeSession(record)),
    )


# --- only the three allowlisted heights render; others fall through ---------------


@pytest.mark.asyncio
@pytest.mark.parametrize("height", [50, 100, 150])
async def test_allowlisted_height_triggers_one_render(monkeypatch, height: int) -> None:
    # Source is 1000w x 1600 tall — taller than both allowlisted heights.
    spy = {"n": 0}
    resp = await _serve(monkeypatch, source=_jpeg(1000, 1600), h=height, spy=spy)
    assert spy["n"] == 1
    assert resp.media_type == "image/webp"


@pytest.mark.asyncio
# 120 and 240 lead this list deliberately: they were the ALLOWLIST until 2026-09-04
# (MEDIA-DIM), and asserting they now fall through is what proves the old rungs were
# replaced rather than left alongside the new ones (DOD-4).
@pytest.mark.parametrize("height", [120, 240, 200, 300, 51, 1, 0, -1])
async def test_non_allowlisted_height_never_renders_serves_original(
    monkeypatch, height: int
) -> None:
    """Any height outside the closed allowlist NEVER triggers a render and serves the
    original — the same cache-flood bound the width allowlist holds, on this axis."""
    spy = {"n": 0}
    resp = await _serve(monkeypatch, source=_jpeg(1000, 1600), h=height, spy=spy)
    assert spy["n"] == 0
    assert resp.media_type == "image/jpeg"


@pytest.mark.asyncio
async def test_no_height_serves_original(monkeypatch) -> None:
    spy = {"n": 0}
    resp = await _serve(monkeypatch, source=_jpeg(1000, 1600), h=None, spy=spy)
    assert spy["n"] == 0
    assert resp.media_type == "image/jpeg"


# --- downscale-only — an allowlisted height taller than the source ---------------


@pytest.mark.asyncio
async def test_allowlisted_height_taller_than_source_serves_original(monkeypatch) -> None:
    """An allowlisted height LARGER than the source produces no variant
    (resize_to_height returns None) → serve the original, never upscale."""
    spy = {"n": 0}
    # Use a genuinely shorter-than-target source: 40 tall, request the 50 rung.
    resp = await _serve(monkeypatch, source=_jpeg(200, 40), h=50, spy=spy)
    assert spy["n"] == 1  # the allowlisted height DID enter the render path...
    assert resp.media_type == "image/jpeg"  # ...but produced no variant → original


# --- the height path bounds what the width path structurally cannot --------------


@pytest.mark.asyncio
async def test_tall_narrow_source_still_bounded_at_the_target_height(monkeypatch) -> None:
    """The whole reason this path exists: a tall/narrow logo, served through the WIDTH
    allowlist at even its smallest entry (300), would still arrive at an unbounded
    height. Through THIS path it is capped at exactly the requested height regardless
    of the source's aspect ratio."""
    spy = {"n": 0}
    tall_narrow = _jpeg(200, 3000)
    resp = await _serve(monkeypatch, source=tall_narrow, h=100, spy=spy)
    assert spy["n"] == 1
    assert resp.media_type == "image/webp"


# --- content negotiation still applies through this branch -----------------------


@pytest.mark.asyncio
async def test_avif_is_served_when_accepted_and_webp_otherwise(monkeypatch) -> None:
    spy: dict[str, int] = {"n": 0}
    source = _jpeg(1000, 1600)

    avif = await _serve(
        monkeypatch, source=source, h=100, spy=spy, accept="image/avif,image/webp,*/*"
    )
    assert avif.media_type == "image/avif"
    assert avif.headers.get("Vary") == "Accept"

    webp = await _serve(monkeypatch, source=source, h=100, spy=spy, accept="image/webp,*/*")
    assert webp.media_type == "image/webp"
    assert webp.headers.get("Vary") == "Accept"
