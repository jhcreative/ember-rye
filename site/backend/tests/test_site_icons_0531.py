"""An icon upload asks for a bounded canvas, and its work stays off the event loop (BACKLOG-0531).

The favicon set pads the mark to a square. The square used to be the mark's LONGEST side, in RGBA,
before any bound: an extreme-aspect PNG that passes the decode cap asked for a canvas of gigabytes.
Now an aspect past ICON_MAX_ASPECT is refused with a named 422 (a favicon of a 100:1 strip is a
line), and the mark is scaled into ICON_PAD_MAX_PX before it is padded, so the canvas is bounded
whatever the source. The decode and the build run in the threadpool, not on the event loop.

`Image.new` is watched, never trusted: a request for a canvas past the bound fails the test BEFORE
Pillow allocates it, so the red run proves the defect without taking the test process down.
"""

from __future__ import annotations

import threading
from collections.abc import Callable
from io import BytesIO
from typing import Any

import httpx
import pytest
from PIL import Image

import core.icons as icons
from core.icons import IconError, generate_favicons

# The largest canvas side the icon pipeline may ask for (ICON_PAD_MAX_PX on the branch).
CANVAS_BOUND = 1024


def _png(width: int, height: int) -> bytes:
    buf = BytesIO()
    Image.new("L", (width, height), 90).save(buf, "PNG")
    return buf.getvalue()


class _MemStorage:
    """In-memory storage for the upload route (the real MEDIA_ROOT is not writable here)."""

    def __init__(self) -> None:
        self.blobs: dict[str, bytes] = {}

    def save(self, key: str, fh: BytesIO, content_type: str) -> None:
        self.blobs[key] = fh.read()


@pytest.fixture(autouse=True)
def _mem_storage(monkeypatch: pytest.MonkeyPatch) -> None:
    import routers.site_settings as site_router

    monkeypatch.setattr(site_router, "get_storage", _MemStorage)


@pytest.fixture
def canvases(monkeypatch: pytest.MonkeyPatch) -> list[tuple[int, int]]:
    """Record every Image.new size; refuse (without allocating) any past the bound."""
    asked: list[tuple[int, int]] = []
    real_new: Callable[..., Image.Image] = Image.new

    def _watched(mode: str, size: tuple[int, int], *a: Any, **k: Any) -> Image.Image:
        asked.append((size[0], size[1]))
        if max(size) > CANVAS_BOUND:
            raise AssertionError(f"an unbounded canvas was requested: {size}")
        return real_new(mode, size, *a, **k)

    monkeypatch.setattr(Image, "new", _watched)
    return asked


@pytest.fixture
def wide_png() -> bytes:
    return _png(30_000, 300)  # 100:1, over the 300 px floor, far under the decode cap


@pytest.fixture
def big_png() -> bytes:
    return _png(6_000, 3_000)  # 2:1, an honest high-resolution export


def test_an_extreme_aspect_icon_is_refused_before_any_canvas(
    wide_png: bytes, canvases: list[tuple[int, int]]
) -> None:
    with pytest.raises(IconError) as exc:
        generate_favicons(raster=wide_png)
    assert exc.value.code == "ICON_BAD_ASPECT"
    assert canvases == []


def test_a_large_icon_is_padded_on_a_bounded_canvas(
    big_png: bytes, canvases: list[tuple[int, int]]
) -> None:
    fs = generate_favicons(raster=big_png)
    assert fs.ico and fs.apple_touch
    assert canvases and max(max(s) for s in canvases) <= CANVAS_BOUND
    assert icons.ICON_PAD_MAX_PX == CANVAS_BOUND


async def test_the_icon_route_refuses_an_extreme_aspect_with_a_named_422(
    admin_client: httpx.AsyncClient, wide_png: bytes, canvases: list[tuple[int, int]]
) -> None:
    async with admin_client as client:
        resp = await client.post(
            "/api/site-settings/icon",
            files={"mark": ("m.png", wide_png, "image/png")},
            data={"favicon_mode": "generate"},
        )
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "ICON_BAD_ASPECT"
    assert "ICON_BAD_ASPECT" not in resp.json()["error"]["message"]  # the registry's words


async def test_the_icon_route_builds_off_the_event_loop(
    admin_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    import routers.site_settings as site_router

    threads: list[bool] = []
    real = generate_favicons

    def _where(**kwargs: Any) -> icons.FaviconSet:
        threads.append(threading.current_thread() is threading.main_thread())
        return real(**kwargs)

    monkeypatch.setattr(site_router, "generate_favicons", _where)
    async with admin_client as client:
        resp = await client.post(
            "/api/site-settings/icon",
            files={"mark": ("m.png", _png(400, 400), "image/png")},
            data={"favicon_mode": "generate"},
        )
    assert resp.status_code == 200
    assert threads == [False]
