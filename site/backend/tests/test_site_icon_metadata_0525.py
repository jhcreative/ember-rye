"""BACKLOG-0525: the site's icon set keeps only Orly's metadata allowlist (RTS-6, 2026-12-03).

The raster logo mark was stored as uploaded, and so was an operator's `.ico`: a logo photographed
on a phone published its GPS from every page's header. Orly's ruling (in the ticket):

  R1  the raster mark passes `admit_image`, 0514's allowlist unchanged; Orientation stays the tag
  R2  an uploaded `.ico` is walked frame by frame: a PNG frame through 0514's stripper, a BMP frame
      kept as is, the file rebuilt from its directory; a directory that does not walk is FAVICON_BAD
  R3  stored marks are re-stripped by 0514's command, dry run first: fresh key, old file deleted
"""

from __future__ import annotations

import struct
import zlib
from io import BytesIO
from pathlib import Path

import httpx
import pytest
from PIL import Image
from PIL.IcoImagePlugin import IcoImageFile
from sqlalchemy.ext.asyncio import AsyncSession

from core.storage import LocalStorage
from models import SiteSettings

MODEL = "SCH-I535"  # IFD0 Model: names the phone
STREET = b"12 Elm St"  # a PNG tEXt comment


class _MemStorage:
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

    def one(self, prefix: str) -> bytes:
        found = [v for k, v in self.blobs.items() if k.startswith(prefix)]
        assert len(found) == 1, sorted(self.blobs)
        return found[0]


@pytest.fixture(autouse=True)
def mem(monkeypatch: pytest.MonkeyPatch) -> _MemStorage:
    import core.serving as serving
    import routers.site_settings as site_router

    m = _MemStorage()
    monkeypatch.setattr(site_router, "get_storage", lambda: m)
    monkeypatch.setattr(serving, "get_storage", lambda: m)
    return m


def _phone_exif() -> Image.Exif:
    ex = Image.Exif()
    ex[0x0110] = MODEL
    ex[0x0112] = 6  # Orientation: kept, as the tag
    gps = ex.get_ifd(0x8825)
    gps[1], gps[2] = "N", (43.0, 39.0, 1.5)
    gps[3], gps[4] = "W", (79.0, 23.0, 2.0)
    return ex


def _phone_jpeg(side: int = 320) -> bytes:
    buf = BytesIO()
    Image.new("RGB", (side, side), (200, 10, 10)).save(buf, "JPEG", exif=_phone_exif().tobytes())
    data = buf.getvalue()
    assert MODEL.encode() in data  # the fixture really carries the leak
    return data


def _chunk(kind: bytes, payload: bytes) -> bytes:
    return (
        struct.pack(">I", len(payload))
        + kind
        + payload
        + struct.pack(">I", zlib.crc32(kind + payload))
    )


def _leaky_png(side: int) -> bytes:
    """A PNG with eXIf (the phone's EXIF) and a tEXt comment, inserted after IHDR."""
    buf = BytesIO()
    Image.new("RGBA", (side, side), (176, 107, 60, 255)).save(buf, "PNG")
    plain = buf.getvalue()
    ihdr_end = 8 + 8 + 13 + 4
    tiff = _phone_exif().tobytes()
    tiff = tiff[6:] if tiff.startswith(b"Exif\x00\x00") else tiff
    extra = _chunk(b"eXIf", tiff) + _chunk(b"tEXt", b"Comment\x00" + STREET)
    return plain[:ihdr_end] + extra + plain[ihdr_end:]


def _bmp_frame(side: int) -> bytes:
    buf = BytesIO()
    Image.new("RGBA", (side, side), (30, 42, 56, 255)).save(
        buf, format="ICO", sizes=[(side, side)], bitmap_format="bmp"
    )
    data = buf.getvalue()
    size, offset = struct.unpack_from("<II", data, 6 + 8)
    return data[offset : offset + size]


def _ico(frames: list[tuple[int, bytes]], trailer: bytes = b"") -> bytes:
    """An ICONDIR over `frames` (side, bytes), laid out in order, plus any unnamed trailer."""
    head = struct.pack("<HHH", 0, 1, len(frames))
    offset = 6 + 16 * len(frames)
    entries, body = b"", b""
    for side, frame in frames:
        entries += struct.pack("<BBBBHHII", side % 256, side % 256, 0, 0, 1, 32, len(frame), offset)
        offset += len(frame)
        body += frame
    return head + entries + body + trailer


def _pixels(data: bytes) -> bytes:
    return Image.open(BytesIO(data)).convert("RGBA").tobytes()


async def _upload(
    client: httpx.AsyncClient, files: dict[str, tuple[str, bytes, str]], mode: str
) -> httpx.Response:
    return await client.post("/api/site-settings/icon", files=files, data={"favicon_mode": mode})


# ---- R1: the raster mark ---------------------------------------------------


async def test_a_phone_photographed_jpeg_mark_comes_back_without_its_gps(
    admin_client: httpx.AsyncClient, mem: _MemStorage
) -> None:
    async with admin_client as client:
        resp = await _upload(
            client, {"mark": ("logo.jpg", _phone_jpeg(), "image/jpeg")}, "generate"
        )
    assert resp.status_code == 200, resp.text
    stored = mem.one("site/icon-mark-")
    assert MODEL.encode() not in stored
    exif = Image.open(BytesIO(stored)).getexif()
    assert dict(exif.get_ifd(0x8825)) == {}  # no GPS IFD
    assert 0x0110 not in exif  # no Model
    assert exif.get(0x0112) == 6  # Orientation kept as the tag (0514, condition 1)
    assert resp.json()["icon_mark_mime"] == "image/jpeg"


async def test_a_png_mark_loses_its_exif_and_text_chunks(
    admin_client: httpx.AsyncClient, mem: _MemStorage
) -> None:
    source = _leaky_png(320)
    async with admin_client as client:
        resp = await _upload(client, {"mark": ("logo.png", source, "image/png")}, "generate")
    assert resp.status_code == 200, resp.text
    stored = mem.one("site/icon-mark-")
    for leak in (MODEL.encode(), STREET, b"eXIf", b"tEXt"):
        assert leak not in stored
    assert _pixels(stored) == _pixels(source)


async def test_a_mark_the_stripper_cannot_walk_is_refused_and_nothing_is_stored(
    admin_client: httpx.AsyncClient, mem: _MemStorage, monkeypatch: pytest.MonkeyPatch
) -> None:
    import routers.site_settings as site_router

    monkeypatch.setattr(site_router, "admit_image", lambda _data: None)
    async with admin_client as client:
        resp = await _upload(
            client, {"mark": ("logo.jpg", _phone_jpeg(), "image/jpeg")}, "generate"
        )
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "ICON_UNREADABLE"
    assert mem.blobs == {}


# ---- R2: the uploaded .ico -------------------------------------------------


async def test_an_uploaded_ico_loses_its_png_frames_metadata_and_keeps_its_pixels(
    admin_client: httpx.AsyncClient, mem: _MemStorage
) -> None:
    png_frame, bmp_frame = _leaky_png(32), _bmp_frame(16)
    source = _ico([(32, png_frame), (16, bmp_frame)], trailer=b"TRAILER " + STREET)
    async with admin_client as client:
        resp = await _upload(
            client,
            {
                "mark": ("logo.png", _leaky_png(320), "image/png"),
                "favicon": ("favicon.ico", source, "image/x-icon"),
            },
            "upload",
        )
    assert resp.status_code == 200, resp.text
    stored = mem.one("site/favicon-")
    for leak in (MODEL.encode(), STREET, b"eXIf", b"tEXt", b"TRAILER"):
        assert leak not in stored
    count = struct.unpack_from("<H", stored, 4)[0]
    assert count == 2
    frames = []
    for i in range(count):
        size, offset = struct.unpack_from("<II", stored, 6 + 16 * i + 8)
        frames.append(stored[offset : offset + size])
    assert frames[1] == bmp_frame  # a DIB has no metadata container: byte-identical
    assert _pixels(frames[0]) == _pixels(png_frame)  # lossless: the PNG frame decodes the same
    ico = Image.open(BytesIO(stored))
    assert isinstance(ico, IcoImageFile)
    assert sorted(ico.ico.sizes()) == [(16, 16), (32, 32)]


@pytest.mark.parametrize(
    "broken",
    [
        struct.pack("<HHH", 0, 1, 0),  # no frames
        struct.pack("<HHH", 0, 1, 1) + struct.pack("<BBBBHHII", 16, 16, 0, 0, 1, 32, 999, 22),
    ],
    ids=["no-frames", "entry-outside-the-file"],
)
async def test_an_ico_whose_directory_does_not_walk_is_favicon_bad(
    admin_client: httpx.AsyncClient, mem: _MemStorage, broken: bytes
) -> None:
    async with admin_client as client:
        resp = await _upload(
            client,
            {
                "mark": ("logo.png", _leaky_png(320), "image/png"),
                "favicon": ("favicon.ico", broken, "image/x-icon"),
            },
            "upload",
        )
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "FAVICON_BAD"
    assert mem.blobs == {}


async def test_an_ico_with_a_jpeg_frame_is_favicon_bad(
    admin_client: httpx.AsyncClient, mem: _MemStorage
) -> None:
    """Orly L1 (v1.1.11 release read): R2 keeps a BMP frame as is because a DIB has no metadata
    container. A frame that is neither a PNG nor a DIB (here a camera JPEG with its EXIF) is
    refused, never kept verbatim; the R3 backfill reads the same refusal as "refused"."""
    from core.icon_metadata import strip_ico
    from core.image_metadata import StripRefused

    ico = _ico([(32, _phone_jpeg(32))])
    with pytest.raises(StripRefused):
        strip_ico(ico, [])
    async with admin_client as client:
        resp = await _upload(
            client,
            {
                "mark": ("logo.png", _leaky_png(320), "image/png"),
                "favicon": ("favicon.ico", ico, "image/x-icon"),
            },
            "upload",
        )
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "FAVICON_BAD"
    assert mem.blobs == {}


# ---- R3: marks stored before the fix ----------------------------------------


async def _stored_set(db: AsyncSession, storage: LocalStorage) -> SiteSettings:
    mark, ico = "site/icon-mark-old.jpg", "site/favicon-old.ico"
    storage.save(mark, BytesIO(_phone_jpeg()), "image/jpeg")
    storage.save(f"{mark}@96.webp", BytesIO(b"cached"), "image/webp")
    storage.save(ico, BytesIO(_ico([(32, _leaky_png(32))])), "image/x-icon")
    row = await db.get(SiteSettings, 1)
    if row is None:
        row = SiteSettings(id=1)
        db.add(row)
    row.icon_mark, row.icon_mark_mime, row.favicon_ico = mark, "image/jpeg", ico
    await db.commit()
    return row


def _files(root: Path) -> dict[str, bytes]:
    return {
        str(p.relative_to(root)): p.read_bytes() for p in sorted(root.rglob("*")) if p.is_file()
    }


async def test_the_dry_run_names_the_mark_and_the_ico_and_writes_nothing(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    from core.site_icon_backfill import strip_site_icons

    storage = LocalStorage(str(tmp_path / "store"))
    await _stored_set(db_session, storage)
    before = _files(tmp_path / "store")

    report = await strip_site_icons(db_session, storage, apply=False)

    assert {o.media_id: o.action for o in report} == {
        "icon_mark": "would strip",
        "favicon_ico": "would strip",
    }
    assert _files(tmp_path / "store") == before
    row = await db_session.get(SiteSettings, 1)
    assert row is not None
    assert (row.icon_mark, row.favicon_ico) == ("site/icon-mark-old.jpg", "site/favicon-old.ico")


async def test_apply_moves_both_to_fresh_keys_and_removes_the_old_files(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    from core.site_icon_backfill import strip_site_icons

    storage = LocalStorage(str(tmp_path / "store"))
    await _stored_set(db_session, storage)

    report = await strip_site_icons(db_session, storage, apply=True)
    assert sorted(o.action for o in report) == ["stripped", "stripped"]

    row = await db_session.get(SiteSettings, 1)
    assert row is not None and row.icon_mark and row.favicon_ico
    assert row.icon_mark.startswith("site/icon-mark-") and row.icon_mark.endswith(".jpg")
    assert row.favicon_ico.startswith("site/favicon-") and row.favicon_ico.endswith(".ico")
    for old in ("site/icon-mark-old.jpg", "site/icon-mark-old.jpg@96.webp", "site/favicon-old.ico"):
        assert not storage.exists(old)
    for key in (row.icon_mark, row.favicon_ico):
        with storage.open(key) as fh:
            data = fh.read()
        assert MODEL.encode() not in data and STREET not in data

    again = await strip_site_icons(db_session, storage, apply=True)
    assert sorted(o.action for o in again) == ["clean", "clean"]


async def test_an_svg_mark_and_an_empty_set_are_left_alone(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    from core.site_icon_backfill import strip_site_icons

    storage = LocalStorage(str(tmp_path / "store"))
    row = await db_session.get(SiteSettings, 1)
    if row is None:
        row = SiteSettings(id=1)
        db_session.add(row)
    storage.save("site/icon-mark-x.svg", BytesIO(b"<svg/>"), "image/svg+xml")
    row.icon_mark, row.icon_mark_mime, row.favicon_ico = (
        "site/icon-mark-x.svg",
        "image/svg+xml",
        None,
    )
    await db_session.commit()

    assert await strip_site_icons(db_session, storage, apply=True) == []


def test_a_generated_ico_strips_to_itself() -> None:
    """The pass must not churn every site's favicon: what `generate_favicons` writes is clean."""
    from core.icon_metadata import strip_ico
    from core.icons import generate_favicons

    ico = generate_favicons(raster=_leaky_png(320)).ico
    dropped: list[str] = []
    assert strip_ico(ico, dropped) == ico
    assert dropped == []
