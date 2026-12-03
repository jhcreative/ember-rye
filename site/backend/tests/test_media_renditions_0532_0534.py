"""The public rendition paths stay cheap and bounded for an anonymous caller (BACKLOG-0532, 0534).

0532: a variant the encoder cannot produce is a refusal, never a 500. The derived axis of a `?w=` or
`?h=` resize fits the encoder's limit; an encode failure serves the original; a failed key is
remembered (in a bounded cache) so the next request does not decode the original again.

0534: focal crops other than the centre persist inside a per-media budget, oldest out first, so no
choice of `fx`/`fy` grows the disk past a constant. The centre crop is outside the budget and is
never evicted. A rendition evicted under a request is served as the original, not a 404.
"""

from __future__ import annotations

import uuid
from io import BytesIO
from pathlib import Path
from typing import Any, cast

import pytest
from PIL import Image
from sqlalchemy.ext.asyncio import AsyncSession

import core.images as images
import core.render_failures as render_failures
import core.serving as serving
import routers.media as media_router
from core.images import crop_key, resize_to_height, resize_to_width
from core.storage import LocalStorage

# The per-media focal-crop budget the design note sets (docs/plans/2026-12-02-0534-0532-media.md).
FOCAL_BUDGET = 48


def _png(width: int, height: int) -> bytes:
    buf = BytesIO()
    Image.new("L", (width, height), 120).save(buf, format="PNG")
    return buf.getvalue()


def _jpeg(width: int, height: int) -> bytes:
    buf = BytesIO()
    Image.new("RGB", (width, height), (90, 90, 90)).save(buf, format="JPEG")
    return buf.getvalue()


class _Media:
    def __init__(self, storage_key: str, content_type: str) -> None:
        self.storage_key = storage_key
        self.content_type = content_type


class _Session:
    def __init__(self, record: _Media) -> None:
        self._record = record

    async def get(self, _model: object, _id: object) -> _Media:
        return self._record

    async def commit(self) -> None:
        return None


def _local(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, source: bytes, ext: str
) -> tuple[Any, str, uuid.UUID]:
    """A real LocalStorage under tmp_path holding one original; both seams pointed at it."""
    storage = LocalStorage(str(tmp_path))
    mid = uuid.uuid4()
    key = f"media/{mid}.{ext}"
    storage.save(key, BytesIO(source), f"image/{ext}")
    monkeypatch.setattr(media_router, "get_storage", lambda: storage)
    monkeypatch.setattr(serving, "get_storage", lambda: storage)
    media_router._variant_locks.clear()
    # getattr: the same helper runs on the branch base, where the failure cache does not exist yet.
    getattr(media_router, "_failed_renders", {}).clear()
    return storage, key, mid


async def _serve(mid: uuid.UUID, key: str, ctype: str, **query: Any) -> Any:
    params: dict[str, Any] = {"w": None, "h": None, "ar": None, "fx": None, "fy": None, "use": None}
    params.update(query)
    return await media_router.serve_media(
        filename=f"{mid}.{key.rsplit('.', 1)[1]}",
        accept=params.pop("accept", ""),
        session=cast(AsyncSession, _Session(_Media(key, ctype))),
        **params,
    )


async def _body(resp: Any) -> bytes:
    return b"".join([chunk async for chunk in resp.body_iterator])


# --- 0532: the derived axis fits the encoder ------------------------------------------------


def test_a_width_variant_of_a_tall_source_fits_the_encoder() -> None:
    """`?w=` on an extreme-aspect source derives a height past WebP's 16,383 px; the resize must
    scale further so both sides fit, and never upscale."""
    out = resize_to_width(_png(100, 20_000), 90)
    assert out is not None
    img = Image.open(BytesIO(out))
    assert max(img.size) <= images.ENCODER_MAX_SIDE
    assert img.width <= 90


def test_a_height_variant_of_a_wide_source_fits_the_encoder() -> None:
    out = resize_to_height(_png(20_000, 100), 90)
    assert out is not None
    img = Image.open(BytesIO(out))
    assert max(img.size) <= images.ENCODER_MAX_SIDE
    assert img.height <= 90


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("size", "query"),
    [((400, 30_000), {"w": 300}), ((30_000, 200), {"h": 150})],
    ids=["w", "h"],
)
async def test_an_extreme_aspect_variant_is_served_not_a_500(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, size: tuple[int, int], query: dict[str, int]
) -> None:
    """End to end on the WebP path (a client without AVIF): the variant renders inside the
    encoder's limit and is cached, where it used to raise on every request."""
    _, key, mid = _local(monkeypatch, tmp_path, _png(*size), "png")
    resp = await _serve(mid, key, "image/png", **query)
    assert resp.media_type == "image/webp"
    img = Image.open(BytesIO(await _body(resp)))
    assert max(img.size) <= images.ENCODER_MAX_SIDE


# --- 0532: an encode failure is a refusal, and it is remembered ------------------------------

_PATHS: dict[str, tuple[str, dict[str, Any]]] = {
    "w": ("resize_to_width", {"w": 400}),
    "h": ("resize_to_height", {"h": 100}),
    "crop": ("crop_to_aspect", {"w": 400, "ar": "4x5", "fx": 0.3, "fy": 0.5}),
}


@pytest.mark.asyncio
@pytest.mark.parametrize("path", sorted(_PATHS))
async def test_an_encode_failure_serves_the_original_and_is_not_rerendered(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, path: str
) -> None:
    """Any of the three render paths: the encoder raising becomes the original, served 200, and a
    second request for the same key does not decode the source again."""
    source = _jpeg(1200, 900)
    _, key, mid = _local(monkeypatch, tmp_path, source, "jpg")
    name, query = _PATHS[path]
    calls = {"n": 0}

    def _boom(*_a: object, **_k: object) -> bytes:
        calls["n"] += 1
        raise ValueError("encoding error 5: Image size exceeds WebP limit of 16383 pixels")

    monkeypatch.setattr(media_router, name, _boom)
    for _ in range(3):
        resp = await _serve(mid, key, "image/jpeg", **query)
        assert resp.status_code == 200
        assert resp.media_type == "image/jpeg"
        assert await _body(resp) == source
    assert calls["n"] == 1


def test_the_failure_cache_is_bounded() -> None:
    render_failures._failed_renders.clear()
    for i in range(render_failures.FAILED_RENDERS_MAX + 50):
        render_failures._remember_failure(f"media/x.jpg@{i}.webp")
    assert len(render_failures._failed_renders) == render_failures.FAILED_RENDERS_MAX
    assert render_failures._failed_recently(
        f"media/x.jpg@{render_failures.FAILED_RENDERS_MAX + 49}.webp"
    )
    assert not render_failures._failed_recently("media/x.jpg@0.webp")  # the oldest went first


# --- 0534: focal crops are bounded per media ------------------------------------------------


def _crops(tmp_path: Path, key: str) -> tuple[list[Path], list[Path]]:
    """(centre crops, focal crops) on disk for one original."""
    name = Path(key).name
    found = [p for p in (tmp_path / "media").glob(f"{name}@*") if p.name.count("-") >= 3]
    centre = [p for p in found if "-0.5-0.5" in p.name]
    return centre, [p for p in found if p not in centre]


@pytest.mark.asyncio
async def test_anonymous_focal_crops_stay_within_the_per_media_budget(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Mint past the budget with distinct focal points: the focal crops on disk never exceed it,
    the newest survives, and the centre crop rendered first is still there."""
    _, key, mid = _local(monkeypatch, tmp_path, _jpeg(900, 600), "jpg")
    await _serve(mid, key, "image/jpeg", w=400, ar="1x1")  # the centre crop
    minted = [(fx / 10, fy / 10) for fy in range(6) for fx in range(11) if (fx, fy) != (5, 5)]
    assert len(minted) > FOCAL_BUDGET
    for fx, fy in minted:
        resp = await _serve(mid, key, "image/jpeg", w=400, ar="1x1", fx=fx, fy=fy)
        assert resp.media_type == "image/webp"
        _, focal = _crops(tmp_path, key)
        assert len(focal) <= FOCAL_BUDGET
    centre, focal = _crops(tmp_path, key)
    assert len(focal) == FOCAL_BUDGET
    assert len(centre) == 1
    last = Path(crop_key(key, 400, "1x1", minted[-1][0], minted[-1][1], "", "webp")).name
    assert last in {p.name for p in focal}
    assert media_router.CROP_FOCAL_BUDGET == FOCAL_BUDGET


@pytest.mark.asyncio
async def test_a_rendition_gone_before_the_open_is_served_as_the_original(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Eviction can delete a rendition between the cache check and the open; the visitor gets the
    original, never a 404 for an image the page names."""
    source = _jpeg(900, 600)
    _, key, mid = _local(monkeypatch, tmp_path, source, "jpg")

    async def _claims_cached(*_a: object, **_k: object) -> bool:
        return True  # cached a moment ago, evicted since

    monkeypatch.setattr(media_router, "get_or_render_crop", _claims_cached)
    resp = await _serve(mid, key, "image/jpeg", w=400, ar="1x1", fx=0.2, fy=0.5)
    assert resp.status_code == 200
    assert await _body(resp) == source


def test_local_storage_lists_renditions_without_the_original_or_partials(tmp_path: Path) -> None:
    storage = LocalStorage(str(tmp_path))
    storage.save("media/a.jpg", BytesIO(b"o"), "image/jpeg")
    storage.save("media/a.jpg@400.webp", BytesIO(b"v"), "image/webp")
    storage.save("media/ab.jpg@400.webp", BytesIO(b"x"), "image/webp")
    (tmp_path / "media" / ".a.jpg@900.webp.1.2.part").write_bytes(b"p")
    assert [k for k, _ in storage.renditions("media/a.jpg")] == ["media/a.jpg@400.webp"]
