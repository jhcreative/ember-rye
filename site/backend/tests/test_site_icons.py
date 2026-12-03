"""Tests for the site icon set — /api/site-settings/icon (ICON-01).

Three layers: the SVG sanitiser (Orly, fail-closed), the favicon generator (ALWAYS a
multi-res .ico + apple-touch), and the upload/serve/delete endpoints incl. serve hardening.
"""

from __future__ import annotations

from io import BytesIO

import httpx
import pytest
from PIL import Image
from PIL.IcoImagePlugin import IcoImageFile

from core.icons import IconError, generate_favicons
from core.svg_safe import SvgError, sanitize_svg

NS = 'xmlns="http://www.w3.org/2000/svg"'
SVG_MARK = (
    f'<svg {NS} width="64" height="64"><rect width="64" height="64" rx="12" fill="#1E2A38"/></svg>'
).encode()
SVG_FAVICON = (
    f'<svg {NS} width="32" height="32"><rect width="32" height="32" fill="#1E2A38"/></svg>'
).encode()
UNSAFE_SVG = f'<svg {NS}><script>alert(1)</script></svg>'.encode()


def _png(side: int) -> bytes:
    buf = BytesIO()
    Image.new("RGBA", (side, side), (176, 107, 60, 255)).save(buf, "PNG")
    return buf.getvalue()


def _ico() -> bytes:
    buf = BytesIO()
    Image.new("RGBA", (48, 48), (30, 42, 56, 255)).save(
        buf, format="ICO", sizes=[(16, 16), (32, 32), (48, 48)]
    )
    return buf.getvalue()


class _MemStorage:
    """In-memory storage — the test backend (real MEDIA_ROOT is /data, read-only here).
    Same seam the media-route tests use: patch get_storage on the router + core.serving."""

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


@pytest.fixture(autouse=True)
def fake_storage(monkeypatch: pytest.MonkeyPatch) -> _MemStorage:
    """Route every icon read/write to in-memory storage (the upload path uses the router's
    get_storage; the serve path uses core.serving's)."""
    import core.serving as serving
    import routers.site_settings as site_router

    mem = _MemStorage()
    monkeypatch.setattr(site_router, "get_storage", lambda: mem)
    monkeypatch.setattr(serving, "get_storage", lambda: mem)
    return mem


# ---- sanitiser (unit, Orly) ------------------------------------------------


def test_sanitiser_accepts_clean_svg() -> None:
    out = sanitize_svg(SVG_MARK)
    assert "<svg" in out.lower() and "rect" in out.lower()


@pytest.mark.parametrize(
    "bad",
    [
        f"<svg {NS}><script>alert(1)</script></svg>",
        f'<svg {NS} onload="x()"><rect/></svg>',
        f'<svg {NS}><rect onclick="x()"/></svg>',
        f'<svg {NS}><a href="https://evil.test">x</a></svg>',
        f'<svg {NS} xmlns:xlink="http://www.w3.org/1999/xlink"><use xlink:href="https://evil.test#a"/></svg>',
        f'<svg {NS}><image href="https://evil.test/x.png"/></svg>',
        f"<svg {NS}><foreignObject><b>x</b></foreignObject></svg>",
        f'<svg {NS}><a href="javascript:alert(1)">x</a></svg>',
        f"<svg {NS}><style>@import url(https://evil.test/x.css)</style></svg>",
        f'<svg {NS}><rect style="fill:url(https://evil.test/x)"/></svg>',
        '<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x "y">]><svg ' + NS + "><rect/></svg>",
        f"<html {NS}><body/></html>",
    ],
)
def test_sanitiser_rejects_unsafe(bad: str) -> None:
    with pytest.raises(SvgError):
        sanitize_svg(bad)


def test_sanitiser_rejects_oversize() -> None:
    with pytest.raises(SvgError) as exc:
        sanitize_svg(f"<svg {NS}>" + "<rect/>" * 100_000 + "</svg>")
    assert exc.value.code == "SVG_TOO_LARGE"


# ---- generator (unit, Pete) ------------------------------------------------


def test_generate_from_svg_yields_multires_ico_and_apple() -> None:
    fs = generate_favicons(svg_markup=SVG_MARK.decode())
    assert fs.ico[:4] == b"\x00\x00\x01\x00"  # ICO magic
    ico = Image.open(BytesIO(fs.ico))
    # `.ico` (the multi-res directory) exists only on IcoImageFile; narrowing also
    # asserts the bytes really opened AS an ICO, which is the point of the test.
    assert isinstance(ico, IcoImageFile)
    assert sorted(ico.ico.sizes()) == [(16, 16), (32, 32), (48, 48)]
    apple = Image.open(BytesIO(fs.apple_touch))
    assert apple.size == (180, 180)
    assert apple.mode == "RGB"  # opaque (iOS-safe)


def test_generate_from_png() -> None:
    fs = generate_favicons(raster=_png(400))
    assert fs.ico[:4] == b"\x00\x00\x01\x00"


def test_generate_rejects_small_raster() -> None:
    with pytest.raises(IconError) as exc:
        generate_favicons(raster=_png(120))
    assert exc.value.code == "ICON_TOO_SMALL"


def test_generate_requires_exactly_one_source() -> None:
    with pytest.raises(ValueError):
        generate_favicons()


# ---- endpoints -------------------------------------------------------------


async def test_upload_requires_admin(anon_client: httpx.AsyncClient) -> None:
    async with anon_client as client:
        resp = await client.post(
            "/api/site-settings/icon",
            files={"mark": ("m.svg", SVG_MARK, "image/svg+xml")},
            data={"favicon_mode": "generate"},
        )
    assert resp.status_code == 401


async def test_svg_mark_generate(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        resp = await client.post(
            "/api/site-settings/icon",
            files={"mark": ("m.svg", SVG_MARK, "image/svg+xml")},
            data={"favicon_mode": "generate", "alt": "Tailor"},
        )
    assert resp.status_code == 200
    body = resp.json()
    assert body["icon_mark"].endswith(".svg")
    assert body["icon_mark_mime"] == "image/svg+xml"
    assert body["favicon_ico"].endswith(".ico")
    assert body["favicon_svg"].endswith(".svg")  # SVG source → crisp favicon kept
    assert body["apple_touch_png"].endswith(".png")
    assert body["icon_alt"] == "Tailor"


async def test_png_mark_generate_has_no_svg_favicon(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        resp = await client.post(
            "/api/site-settings/icon",
            files={"mark": ("m.png", _png(400), "image/png")},
            data={"favicon_mode": "generate"},
        )
    assert resp.status_code == 200
    body = resp.json()
    assert body["icon_mark"].endswith(".png")
    assert body["icon_mark_mime"] == "image/png"
    assert body["favicon_ico"].endswith(".ico")
    assert body["favicon_svg"] is None  # raster source → no SVG favicon


async def test_svg_favicon_upload(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        resp = await client.post(
            "/api/site-settings/icon",
            files={
                "mark": ("m.svg", SVG_MARK, "image/svg+xml"),
                "favicon": ("f.svg", SVG_FAVICON, "image/svg+xml"),
            },
            data={"favicon_mode": "upload"},
        )
    assert resp.status_code == 200
    assert resp.json()["favicon_svg"].endswith(".svg")


async def test_ico_favicon_upload(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        resp = await client.post(
            "/api/site-settings/icon",
            files={
                "mark": ("m.svg", SVG_MARK, "image/svg+xml"),
                "favicon": ("f.ico", _ico(), "image/x-icon"),
            },
            data={"favicon_mode": "upload"},
        )
    assert resp.status_code == 200
    body = resp.json()
    assert body["favicon_ico"].endswith(".ico")
    assert body["favicon_svg"] is None  # uploaded ICO → no SVG favicon


async def test_too_small_png_rejected(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        resp = await client.post(
            "/api/site-settings/icon",
            files={"mark": ("m.png", _png(120), "image/png")},
            data={"favicon_mode": "generate"},
        )
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "ICON_TOO_SMALL"


async def test_unsafe_svg_rejected(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        resp = await client.post(
            "/api/site-settings/icon",
            files={"mark": ("m.svg", UNSAFE_SVG, "image/svg+xml")},
            data={"favicon_mode": "generate"},
        )
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "SVG_UNSAFE"


async def test_serve_route_hardens_svg(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        up = await client.post(
            "/api/site-settings/icon",
            files={"mark": ("m.svg", SVG_MARK, "image/svg+xml")},
            data={"favicon_mode": "generate"},
        )
        served = await client.get(up.json()["icon_mark"])
    assert served.status_code == 200
    assert served.headers["content-type"].startswith("image/svg+xml")
    assert served.headers["x-content-type-options"] == "nosniff"
    assert "sandbox" in served.headers.get("content-security-policy", "")


async def test_serve_rejects_bad_extension(anon_client: httpx.AsyncClient) -> None:
    async with anon_client as client:
        resp = await client.get("/api/site-settings/icon/nope.txt")
    assert resp.status_code == 404


async def test_replacing_the_set_keeps_the_prior_urls_serving(
    admin_client: httpx.AsyncClient,
) -> None:
    """A replace must not 404 the urls a live page is still holding.

    Icon urls are uid-keyed and baked into the document head by the root loader, so at the
    instant an author saves a new set every already-loaded tab still requests the OLD ones.
    Deleting on replace made those hard 404s (the icon-set e2e flake, run 30206960798).
    """
    async with admin_client as client:
        first = (
            await client.post(
                "/api/site-settings/icon",
                files={"mark": ("m.svg", SVG_MARK, "image/svg+xml")},
                data={"favicon_mode": "generate"},
            )
        ).json()

        second = (
            await client.post(
                "/api/site-settings/icon",
                files={"mark": ("m2.svg", SVG_MARK, "image/svg+xml")},
                data={"favicon_mode": "generate"},
            )
        ).json()

        # The replace really did mint a new set (otherwise this test proves nothing).
        assert second["favicon_ico"] != first["favicon_ico"]
        assert second["apple_touch_png"] != first["apple_touch_png"]

        # The two the document head carries — the exact pair that 404'd in CI.
        for url in (first["favicon_ico"], first["apple_touch_png"], first["icon_mark"]):
            stale = await client.get(url)
            assert stale.status_code == 200, f"prior icon url 404'd after replace: {url}"

        # …and the new set serves too.
        assert (await client.get(second["favicon_ico"])).status_code == 200


async def test_delete_clears_the_set(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        await client.post(
            "/api/site-settings/icon",
            files={"mark": ("m.svg", SVG_MARK, "image/svg+xml")},
            data={"favicon_mode": "generate"},
        )
        resp = await client.delete("/api/site-settings/icon")
    assert resp.status_code == 200
    body = resp.json()
    assert body["icon_mark"] is None
    assert body["favicon_ico"] is None
    assert body["apple_touch_png"] is None
