"""GALLERY-02 — image variant serve hardening (closes Orly's PR #6 Medium + Low).

Two properties, each the case its level uniquely proves:

  AC-2 (Medium) — concurrent cold-cache requests for the SAME variant collapse to a
       SINGLE render (per-key lock). Only a concurrency test can show this; a serial
       test renders once trivially. Proven against the real `get_or_render_variant`
       seam with a fake storage + a render spy.
  AC-3 (Low)   — a source over the decode cap is rejected by DECLARED dimensions in
       `_open`, before `.load()` allocates pixels.
"""

from __future__ import annotations

import asyncio
from io import BytesIO

import pytest
from PIL import Image

import core.images as images
import routers.media as media_router


def _png(width: int, height: int) -> bytes:
    buf = BytesIO()
    Image.new("RGB", (width, height), (1, 2, 3)).save(buf, format="PNG")
    return buf.getvalue()


# --- AC-2: concurrent cold-cache collapse ----------------------------------------


class _FakeStorage:
    """Minimal in-memory storage: enough for the variant helper (open/save), so the
    test exercises the real lock/threadpool path without the disk backend."""

    def __init__(self, source_key: str, source_bytes: bytes) -> None:
        self._blobs: dict[str, bytes] = {source_key: source_bytes}

    def open(self, key: str) -> BytesIO:
        if key not in self._blobs:
            raise FileNotFoundError(key)
        return BytesIO(self._blobs[key])

    def save(self, key: str, fh: BytesIO, content_type: str) -> None:
        self._blobs[key] = fh.read()


@pytest.mark.asyncio
async def test_concurrent_cold_cache_collapses_to_one_render(monkeypatch) -> None:
    """AC-2 — six simultaneous requests for one uncached variant render it ONCE."""
    calls = {"n": 0}

    def _spy_resize(
        data: bytes, width: int, quality: int = 82, fmt: str = "WEBP"
    ) -> bytes:
        calls["n"] += 1
        buf = BytesIO()
        Image.new("RGB", (width, max(1, width // 2))).save(buf, format="WEBP")
        return buf.getvalue()

    # The helper calls resize_to_width by the name bound in routers.media.
    monkeypatch.setattr(media_router, "resize_to_width", _spy_resize)
    media_router._variant_locks.clear()  # fresh key (clean state, PQ-7)

    storage = _FakeStorage("media/src.png", b"original-bytes")
    variant_key = "media/src.png@600.webp"

    results = await asyncio.gather(
        *(
            media_router.get_or_render_variant(storage, "media/src.png", variant_key, 600)
            for _ in range(6)
        )
    )

    assert all(results)  # every caller ends up with a servable variant...
    assert calls["n"] == 1  # ...but it was rendered exactly once (no N× amplification)


@pytest.mark.asyncio
async def test_cached_variant_serves_without_rendering(monkeypatch) -> None:
    """A warm cache never calls the renderer at all."""
    calls = {"n": 0}
    monkeypatch.setattr(
        media_router, "resize_to_width", lambda *a: calls.__setitem__("n", calls["n"] + 1)
    )
    media_router._variant_locks.clear()
    storage = _FakeStorage("media/src.png", b"orig")
    variant_key = "media/src.png@600.webp"
    storage.save(variant_key, BytesIO(b"already-here"), "image/webp")  # pre-warm

    produced = await media_router.get_or_render_variant(
        storage, "media/src.png", variant_key, 600
    )
    assert produced is True
    assert calls["n"] == 0


# --- BACKLOG-0117: the lock table gives its memory back -----------------------------


def _stub_render(monkeypatch: pytest.MonkeyPatch) -> None:
    def _resize(data: bytes, width: int, quality: int = 82, fmt: str = "WEBP") -> bytes:
        buf = BytesIO()
        Image.new("RGB", (width, max(1, width // 2))).save(buf, format="WEBP")
        return buf.getvalue()

    monkeypatch.setattr(media_router, "resize_to_width", _resize)


@pytest.mark.asyncio
async def test_a_finished_render_leaves_no_lock_behind(monkeypatch) -> None:
    """BACKLOG-0117 — the per-key locks exist only while someone holds or waits on one.

    Before: every variant key ever rendered left an `asyncio.Lock` in a process-global dict
    with no eviction, so the table grew for the life of the process — up to media count ×
    every key the serve path can mint, reachable unauthenticated.
    """
    _stub_render(monkeypatch)
    media_router._variant_locks.clear()
    storage = _FakeStorage("media/src.png", b"original-bytes")

    for w in (300, 400, 600, 900, 1600):
        assert await media_router.get_or_render_variant(
            storage, "media/src.png", f"media/src.png@{w}.webp", w
        )

    assert media_router._variant_locks == {}


@pytest.mark.asyncio
async def test_contended_locks_still_serialise_and_are_then_released(monkeypatch) -> None:
    """Eviction must not break the collapse: waiters on one key share ONE lock while it is
    held (so the render still happens once), and the entry goes when the last one leaves."""
    calls = {"n": 0}

    def _resize(data: bytes, width: int, quality: int = 82, fmt: str = "WEBP") -> bytes:
        calls["n"] += 1
        buf = BytesIO()
        Image.new("RGB", (width, max(1, width // 2))).save(buf, format="WEBP")
        return buf.getvalue()

    monkeypatch.setattr(media_router, "resize_to_width", _resize)
    media_router._variant_locks.clear()
    storage = _FakeStorage("media/src.png", b"original-bytes")

    results = await asyncio.gather(
        *(
            media_router.get_or_render_variant(
                storage, "media/src.png", "media/src.png@600.webp", 600
            )
            for _ in range(6)
        )
    )

    assert all(results)
    assert calls["n"] == 1
    assert media_router._variant_locks == {}


def test_the_per_media_variant_ceiling_is_computed_not_asserted() -> None:
    """BACKLOG-0117 — the cache-flood bound is arithmetic over the closed sets, done in code.

    The comment it replaces said 726 when the real figure was 2,904 (and 3,872 once 1x1
    joined the aspects). A pinned number here means changing any allowlist fails this test
    and makes whoever changed it read the new ceiling out loud.
    """
    assert media_router.FOCAL_BUCKETS == 11
    # 5 aspects since BACKLOG-0499 added 16x9 (4,840; it was 3,872 with four). BACKLOG-0594 gives
    # the 4x5 crop two more widths (the hero's phone rungs) and the plain path three (its desktop).
    assert media_router.CROP_VARIANTS_PER_MEDIA == (4 * 2 + 4) * 11 * 11 * 2 * 2 == 5808
    assert media_router.VARIANTS_PER_MEDIA == 5808 + 10 * 2 * 2 + 3 * 2 * 2 == 5860
    # The grid really has 11 buckets: sweep 0..1 finely through the real quantiser.
    buckets = {media_router._quantize_focal(i / 1000) for i in range(1001)}
    assert len({round(b, 6) for b in buckets}) == media_router.FOCAL_BUCKETS


# --- AC-3: decode cap by declared dimensions -------------------------------------


def test_open_rejects_oversize_by_declared_dims(monkeypatch) -> None:
    """AC-3 — a source whose declared pixel count exceeds the cap is refused in
    `_open` (before `.load()`). Pinning the cap tiny lets a small test image stand
    in for a gigapixel bomb without allocating one."""
    monkeypatch.setattr(images, "MAX_DECODE_PIXELS", 100)  # 600×600 = 360k ≫ 100
    with pytest.raises(images.LogoError):
        images._open(_png(600, 600))


def test_resize_to_width_serves_original_on_oversize(monkeypatch) -> None:
    """AC-3 — the public serve path degrades safely: an over-cap source yields no
    variant (None), so the route serves the original rather than decoding the bomb."""
    monkeypatch.setattr(images, "MAX_DECODE_PIXELS", 100)
    assert images.resize_to_width(_png(600, 600), 400) is None
