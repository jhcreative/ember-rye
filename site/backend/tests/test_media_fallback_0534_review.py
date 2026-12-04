"""An original served in place of a rendition is a stand-in, so it is never cached as the rendition
(BACKLOG-0532, 0534; Cesar's review, 2026-12-02).

THE INVARIANTS.
1. When a rendition could not be produced (the encoder refused) or went missing under the request
   (a focal crop evicted by the budget), the original answers the rendition's URL with a short
   cache life, never `immutable` for a year: a browser or a CDN would otherwise keep the stand-in
   long after the rendition exists.
2. A rendition that is simply not needed (the source is already smaller than the width asked)
   is a permanent answer, so the original keeps the immutable year there.
3. An evicted rendition is an expected state of the budget, not a half-restored volume: it logs
   no "restored together" warning.
4. The focal-crop budget holds one focal point's whole working set (every aspect, width, format
   and quality token), so a page's own crops never evict each other.
"""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

import pytest

import routers.media as media_router
from tests.test_media_renditions_0532_0534 import _PATHS, _body, _jpeg, _local, _serve

_IMMUTABLE = "immutable"


def _short_lived(resp: Any) -> bool:
    """A Cache-Control with no `immutable` and a max-age of ten minutes or less (or no-store)."""
    cc = resp.headers.get("cache-control", "")
    if _IMMUTABLE in cc:
        return False
    if "no-store" in cc:
        return True
    parts = cc.replace(" ", "").split(",")
    ages = [int(p.split("=", 1)[1]) for p in parts if p.startswith("max-age=")]
    return bool(ages) and max(ages) <= 600


@pytest.mark.asyncio
@pytest.mark.parametrize("path", sorted(_PATHS))
async def test_an_original_standing_in_for_a_failed_rendition_is_short_lived(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, path: str
) -> None:
    source = _jpeg(1200, 900)
    _, key, mid = _local(monkeypatch, tmp_path, source, "jpg")
    name, query = _PATHS[path]

    def _boom(*_a: object, **_k: object) -> bytes:
        raise ValueError("encoder refused")

    monkeypatch.setattr(media_router, name, _boom)
    # The first request fails the render; the second meets the remembered failure.
    for _ in range(2):
        resp = await _serve(mid, key, "image/jpeg", **query)
        assert resp.status_code == 200
        assert await _body(resp) == source
        assert _short_lived(resp), resp.headers.get("cache-control")


@pytest.mark.asyncio
async def test_an_original_standing_in_for_an_evicted_rendition_is_short_lived_and_quiet(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    source = _jpeg(900, 600)
    _, key, mid = _local(monkeypatch, tmp_path, source, "jpg")

    async def _claims_cached(*_a: object, **_k: object) -> bool:
        return True  # cached a moment ago, evicted since

    monkeypatch.setattr(media_router, "get_or_render_crop", _claims_cached)
    with caplog.at_level(logging.WARNING):
        resp = await _serve(mid, key, "image/jpeg", w=400, ar="1x1", fx=0.2, fy=0.5)
    assert resp.status_code == 200
    assert await _body(resp) == source
    assert _short_lived(resp), resp.headers.get("cache-control")
    assert not [r for r in caplog.records if "restored together" in r.getMessage()]


@pytest.mark.asyncio
async def test_an_original_that_needs_no_rendition_keeps_the_immutable_year(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    source = _jpeg(300, 200)  # narrower than the width asked: never upscaled, a permanent answer
    _, key, mid = _local(monkeypatch, tmp_path, source, "jpg")
    resp = await _serve(mid, key, "image/jpeg", w=400)
    assert await _body(resp) == source
    assert _IMMUTABLE in resp.headers.get("cache-control", "")


def test_the_focal_budget_holds_one_focal_points_working_set() -> None:
    """Pinned like VARIANTS_PER_MEDIA: a new aspect, width, format or quality token changes the
    working set, fails the number here, and must be checked against the budget out loud."""
    working = getattr(media_router, "CROP_FOCAL_WORKING_SET", None)
    # (4 aspects x 2 widths + 4x5 x 4 widths, BACKLOG-0594's hero rungs) x formats x quality tokens:
    # 48, exactly the budget. A hero, its card and its cover share the hero's focal point.
    assert working == (4 * 2 + 4) * 2 * 2 == 48
    assert media_router.CROP_FOCAL_BUDGET >= working
