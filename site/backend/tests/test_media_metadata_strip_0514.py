"""BACKLOG-0514: a stored original keeps only Orly's allowlist of metadata (RTS-6, 2026-11-29).

Uploads were stored byte for byte, so a phone photo published where it was taken: the gallery
zoom, the cover zoom and the Person image all link the original. These tests hold Orly's
conditions on the build, one by one:

  C1  lossless: the strip rewrites containers, never pixels (the JPEG scan, the PNG IDAT, the
      WebP VP8L and the decoded GIF frames are identical), and Orientation stays a tag
  C2  renditions and the stored size honor Orientation: portrait in, portrait out
  C3  every door that stores an original strips: upload, the byte restore, the seed
  C5  fail closed on structure (415, nothing stored), open on metadata (an XMP packet with a
      DOCTYPE stores with no XMP, and the upload succeeds)
  C6  one fixture per container (tests/fixtures/metadata, built by its build.py with exiftool);
      each passes `exiftool -a -G1` with only the allowlist left

C4 (the importer stays byte-exact) is test_media_metadata_backfill_0514.py's, beside the command
that cleans an imported library.
"""

from __future__ import annotations

import hashlib
import json
import shutil
import struct
import subprocess
import zlib
from collections.abc import Iterator
from io import BytesIO
from pathlib import Path

import httpx
import pytest
from PIL import Image
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

import routers.media as media_router
from core.bootstrap import ensure_seed_media
from core.config import Settings, get_settings
from core.images import crop_to_aspect, probe_dimensions, resize_to_width
from models import Media
from tests.fixtures.metadata.build import ARTIST, COPYRIGHT, CREDIT, LEAKS, WEB_STATEMENT, WORK_URL

pytestmark = pytest.mark.usefixtures("seed_home")

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "metadata"


def _fixture(name: str) -> bytes:
    return (FIXTURES / name).read_bytes()


class _MemStorage:
    def __init__(self) -> None:
        self.blobs: dict[str, bytes] = {}

    def save(self, key: str, fh: BytesIO, content_type: str) -> None:
        self.blobs[key] = fh.read()

    def exists(self, key: str) -> bool:
        return key in self.blobs

    def open(self, key: str) -> BytesIO:
        if key not in self.blobs:
            raise FileNotFoundError(key)
        return BytesIO(self.blobs[key])

    def delete(self, key: str) -> None:
        self.blobs.pop(key, None)

    def delete_with_renditions(self, key: str) -> None:
        for k in [k for k in self.blobs if k == key or k.startswith(f"{key}@")]:
            del self.blobs[k]

    def url_for(self, storage_key: str) -> str:
        return f"/api/media/{storage_key}"


@pytest.fixture
def mem_storage(monkeypatch: pytest.MonkeyPatch) -> _MemStorage:
    mem = _MemStorage()
    monkeypatch.setattr(media_router, "get_storage", lambda: mem)
    return mem


async def _upload(client: httpx.AsyncClient, name: str, data: bytes) -> httpx.Response:
    return await client.post("/api/media", files={"file": (name, data, "application/octet-stream")})


async def _stored(client: httpx.AsyncClient, mem: _MemStorage, name: str, data: bytes) -> bytes:
    resp = await _upload(client, name, data)
    assert resp.status_code == 201, resp.text
    (key,) = [k for k in mem.blobs if k.endswith(resp.json()["id"] + "." + name.rsplit(".", 1)[1])]
    return mem.blobs[key]


# --- the oracle: exiftool, with only the allowlist left ---------------------------------------

#: What may survive, by exiftool's `Group:Tag`. Orly's table, plus the structural tags exiftool
#: derives from the image itself (dimensions, the coding, the ICC profile's own fields, which are
#: kept whole). Anything else in the output is a leak, including a Warning.
_CREDIT_TAGS = {
    "XMP-dc:Creator",
    "XMP-dc:Rights",
    "XMP-photoshop:Credit",
    "XMP-xmpRights:Marked",
    "XMP-xmpRights:WebStatement",
    "XMP-iptcCore:CreatorWorkURL",
}
_DERIVED = {"ExifTool:ExifToolVersion", "Composite:ImageSize", "Composite:Megapixels"}
ALLOWED = {
    "jpg": _CREDIT_TAGS
    | _DERIVED
    | {
        "IFD0:Orientation",
        "IFD0:Artist",
        "IFD0:Copyright",
        "IPTC:CodedCharacterSet",
        "IPTC:By-line",
        "IPTC:Credit",
        "IPTC:CopyrightNotice",
        "JFIF:JFIFVersion",
        "JFIF:ResolutionUnit",
        "JFIF:XResolution",
        "JFIF:YResolution",
        "File:FileType",
        "File:FileTypeExtension",
        "File:MIMEType",
        "File:ExifByteOrder",
        "File:CurrentIPTCDigest",
        "File:ImageWidth",
        "File:ImageHeight",
        "File:EncodingProcess",
        "File:BitsPerSample",
        "File:ColorComponents",
        "File:YCbCrSubSampling",
    },
    "png": _CREDIT_TAGS
    | _DERIVED
    | {
        "File:FileType",
        "File:FileTypeExtension",
        "File:MIMEType",
        "PNG:ImageWidth",
        "PNG:ImageHeight",
        "PNG:BitDepth",
        "PNG:ColorType",
        "PNG:Compression",
        "PNG:Filter",
        "PNG:Interlace",
    },
    "webp": _CREDIT_TAGS
    | _DERIVED
    | {
        "IFD0:Orientation",
        "IFD0:Artist",
        "IFD0:Copyright",
        "File:FileType",
        "File:FileTypeExtension",
        "File:MIMEType",
        "File:ExifByteOrder",
        "RIFF:WebP_Flags",
        "RIFF:ImageWidth",
        "RIFF:ImageHeight",
        "RIFF:AlphaIsUsed",
    },
    "gif": _DERIVED
    | {
        "File:FileType",
        "File:FileTypeExtension",
        "File:MIMEType",
        "GIF:GIFVersion",
        "GIF:ImageWidth",
        "GIF:ImageHeight",
        "GIF:HasColorMap",
        "GIF:ColorResolutionDepth",
        "GIF:BitsPerPixel",
        "GIF:BackgroundColor",
        "GIF:AnimationIterations",
        "GIF:TransparentColor",
        "GIF:FrameCount",
        "GIF:Duration",
    },
}


def _exiftool(data: bytes, ext: str, tmp_path: Path, ran: str) -> dict[str, object]:
    """The oracle. Every test calls it LAST, so only its tag listing skips without exiftool.

    `ran` names the checks above it that did run, and the skip says so (v1.1.8 review S4).
    scripts/local-gate.sh requires exiftool; CI has none.
    """
    exe = shutil.which("exiftool")
    if exe is None:
        pytest.skip(
            "exiftool is not on PATH: skipped only the exiftool tag listing "
            f"(allowlist and credit tags); ran: {ran}"
        )
    path = tmp_path / f"stored.{ext}"
    path.write_bytes(data)
    out = subprocess.run([exe, "-j", "-a", "-G1", "-s", str(path)], capture_output=True, check=True)
    tags: dict[str, object] = json.loads(out.stdout)[0]
    return {k: v for k, v in tags.items() if not k.startswith(("System:", "SourceFile"))}


def _assert_only_allowlist(data: bytes, ext: str, tmp_path: Path, ran: str) -> dict[str, object]:
    tags = _exiftool(data, ext, tmp_path, ran)
    left = {k for k in tags if not k.startswith(("ICC_Profile:", "ICC-header:", "ICC-"))}
    assert left - ALLOWED[ext] == set(), (
        f"metadata outside the allowlist survived: {left - ALLOWED[ext]}"
    )
    return tags


def _assert_no_leaks(data: bytes) -> None:
    found = [m for m in LEAKS if m in data]
    assert found == [], f"dropped metadata survived in the stored bytes: {found}"


def _assert_credit_bytes(data: bytes) -> None:
    """The house credit, read from the bytes, so it is checked with or without exiftool."""
    credit = (ARTIST, COPYRIGHT, CREDIT, WEB_STATEMENT, WORK_URL)
    missing = [v for v in credit if v.encode() not in data]
    assert missing == [], f"the house credit is missing from the stored bytes: {missing}"


def _assert_house_credit(tags: dict[str, object], *, exif: bool, iptc: bool) -> None:
    assert tags["XMP-dc:Creator"] == ARTIST
    assert tags["XMP-dc:Rights"] == COPYRIGHT
    assert tags["XMP-photoshop:Credit"] == CREDIT
    assert tags["XMP-xmpRights:Marked"] is True
    assert tags["XMP-xmpRights:WebStatement"] == WEB_STATEMENT
    assert tags["XMP-iptcCore:CreatorWorkURL"] == WORK_URL
    if exif:
        assert tags["IFD0:Artist"] == ARTIST
        assert tags["IFD0:Copyright"] == COPYRIGHT
    if iptc:
        assert tags["IPTC:By-line"] == ARTIST
        assert tags["IPTC:Credit"] == CREDIT
        assert tags["IPTC:CopyrightNotice"] == COPYRIGHT


def _pixels(data: bytes) -> list[str]:
    """Each frame's decoded pixels, hashed: identical bytes in, identical pixels out."""
    img = Image.open(BytesIO(data))
    frames = []
    for i in range(getattr(img, "n_frames", 1)):
        img.seek(i)
        frames.append(hashlib.sha256(img.convert("RGBA").tobytes()).hexdigest())
    return frames


# --- C6: one fixture per container --------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_phone_jpeg_comes_back_with_only_the_allowlist(
    admin_client: httpx.AsyncClient, mem_storage: _MemStorage, tmp_path: Path
) -> None:
    source = _fixture("phone.jpg")
    stored = await _stored(admin_client, mem_storage, "phone.jpg", source)

    _assert_no_leaks(stored)
    _assert_credit_bytes(stored)
    # The ICC profile is kept whole: it is how the colours are drawn.
    assert Image.open(BytesIO(stored)).info.get("icc_profile") == Image.open(
        BytesIO(source)
    ).info.get("icc_profile")

    tags = _assert_only_allowlist(
        stored, "jpg", tmp_path, "the leak scan, the credit bytes, the ICC profile"
    )
    _assert_house_credit(tags, exif=True, iptc=True)
    assert not any(k.startswith("GPS:") or k.startswith("IFD1:") for k in tags)
    assert "Photoshop:PhotoshopThumbnail" not in tags
    assert "File:Comment" not in tags


@pytest.mark.asyncio
async def test_the_jpeg_scan_is_byte_identical(
    admin_client: httpx.AsyncClient, mem_storage: _MemStorage
) -> None:
    """C1. base.jpg is the same pixels before any metadata went in; its scan (SOS to EOI) must
    appear verbatim in the stored file, and the file must END there: the trailer is gone."""
    base = _fixture("base.jpg")
    scan = base[base.index(b"\xff\xda") :]
    assert scan.endswith(b"\xff\xd9")
    stored = await _stored(admin_client, mem_storage, "phone.jpg", _fixture("phone.jpg"))
    assert stored.endswith(scan)
    assert _pixels(stored) == _pixels(base)


@pytest.mark.asyncio
async def test_a_png_keeps_its_idat_and_loses_exif_and_text(
    admin_client: httpx.AsyncClient, mem_storage: _MemStorage, tmp_path: Path
) -> None:
    source = _fixture("credit.png")
    stored = await _stored(admin_client, mem_storage, "credit.png", source)

    _assert_no_leaks(stored)
    for chunk in (b"eXIf", b"tEXt", b"zTXt", b"tIME"):
        assert chunk not in stored
    _assert_credit_bytes(stored)
    assert _png_chunks(stored, b"IDAT") == _png_chunks(source, b"IDAT")

    tags = _assert_only_allowlist(
        stored,
        "png",
        tmp_path,
        "the leak scan, the dropped-chunk scan, the credit bytes, IDAT byte-identical",
    )
    _assert_house_credit(tags, exif=False, iptc=False)


@pytest.mark.asyncio
async def test_a_webp_keeps_its_bitstream_and_rebuilds_exif_and_xmp(
    admin_client: httpx.AsyncClient, mem_storage: _MemStorage, tmp_path: Path
) -> None:
    source = _fixture("credit.webp")
    stored = await _stored(admin_client, mem_storage, "credit.webp", source)

    _assert_no_leaks(stored)
    _assert_credit_bytes(stored)
    assert struct.unpack("<I", stored[4:8])[0] == len(stored) - 8  # the RIFF size, rewritten
    assert _riff_chunks(stored, b"VP8L") == _riff_chunks(source, b"VP8L")

    tags = _assert_only_allowlist(
        stored,
        "webp",
        tmp_path,
        "the leak scan, the credit bytes, the RIFF size, VP8L byte-identical",
    )
    _assert_house_credit(tags, exif=True, iptc=False)
    assert tags["RIFF:WebP_Flags"] == "XMP, EXIF"


@pytest.mark.asyncio
async def test_a_gif_loses_its_comment_and_xmp_and_keeps_its_loop(
    admin_client: httpx.AsyncClient, mem_storage: _MemStorage, tmp_path: Path
) -> None:
    source = _fixture("comment.gif")
    stored = await _stored(admin_client, mem_storage, "comment.gif", source)

    _assert_no_leaks(stored)
    assert b"XMP DataXMP" not in stored
    assert b"NETSCAPE2.0" in stored
    assert _pixels(stored) == _pixels(source)

    tags = _assert_only_allowlist(
        stored, "gif", tmp_path, "the leak scan, the XMP and loop bytes, every frame's pixels"
    )
    assert tags["GIF:FrameCount"] == 2


# --- C1 + C2: Orientation is a tag, and the renditions and the stored size honor it -----------


@pytest.mark.asyncio
async def test_orientation_survives_as_the_tag_and_the_stored_size_is_portrait(
    admin_client: httpx.AsyncClient, mem_storage: _MemStorage
) -> None:
    source = _fixture("rotated.jpg")  # 400x300 stored, Orientation 6: drawn 300x400
    resp = await _upload(admin_client, "rotated.jpg", source)
    assert resp.status_code == 201, resp.text
    assert (resp.json()["width"], resp.json()["height"]) == (300, 400)
    (stored,) = mem_storage.blobs.values()
    assert Image.open(BytesIO(stored)).getexif().get(0x0112) == 6
    assert Image.open(BytesIO(stored)).size == (400, 300)  # the pixels were not rotated


def test_probe_dimensions_returns_the_size_a_browser_draws() -> None:
    assert probe_dimensions(_fixture("rotated.jpg")) == (300, 400)


def test_a_width_rendition_of_a_rotated_photo_is_portrait_and_upright() -> None:
    out = resize_to_width(_fixture("rotated.jpg"), 200)
    assert out is not None
    img = Image.open(BytesIO(out)).convert("RGB")
    assert img.size == (200, 267)
    # Stored, the top band is red; upright (rotated 90 degrees clockwise) it is the right edge.
    px = img.getpixel((195, 130))
    assert isinstance(px, tuple)
    assert px[0] > 150 and px[2] < 100


def test_a_crop_rendition_of_a_rotated_photo_is_cut_from_the_upright_image() -> None:
    out = crop_to_aspect(_fixture("rotated.jpg"), 240, 4, 5)
    assert out is not None
    # Upright the source is 300x400; a 4:5 window of it is 300x375, downscaled to 240x300, and
    # its red band runs down the right edge. Cut from the sideways pixels, the size happens to
    # match, so the colour is what tells the two apart: there the band is along the top.
    img = Image.open(BytesIO(out)).convert("RGB")
    assert img.size == (240, 300)
    right, top = img.getpixel((235, 150)), img.getpixel((120, 5))
    assert isinstance(right, tuple) and isinstance(top, tuple)
    assert right[0] > 150 and right[2] < 100
    assert top[2] > 150 and top[0] < 100


# --- C5: fail closed on structure, open on metadata ---------------------------------------------


def _with_xmp(jpeg: bytes, packet: bytes) -> bytes:
    payload = b"http://ns.adobe.com/xap/1.0/\x00" + packet
    seg = b"\xff\xe1" + struct.pack(">H", len(payload) + 2) + payload
    return jpeg[:2] + seg + jpeg[2:]


_DOCTYPE_XMP = (
    b'<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;">]>'
    b'<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">'
    b'<rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator><rdf:Seq>'
    b"<rdf:li>&b;</rdf:li></rdf:Seq></dc:creator></rdf:Description></rdf:RDF></x:xmpmeta>"
)


@pytest.mark.asyncio
async def test_an_xmp_packet_with_a_doctype_stores_with_no_xmp_and_the_upload_succeeds(
    admin_client: httpx.AsyncClient, mem_storage: _MemStorage
) -> None:
    stored = await _stored(
        admin_client, mem_storage, "x.jpg", _with_xmp(_fixture("base.jpg"), _DOCTYPE_XMP)
    )
    assert b"ns.adobe.com/xap" not in stored
    assert b"ENTITY" not in stored and b"aaaa" not in stored


@pytest.mark.asyncio
async def test_an_oversized_xmp_packet_is_dropped_not_parsed(
    admin_client: httpx.AsyncClient, mem_storage: _MemStorage
) -> None:
    """A JPEG APP1 cannot hold more than 64 KiB, so the cap is a PNG's (or a WebP's) to hit."""
    filler = b"<!-- " + b"x" * 65_536 + b" -->"
    packet = (
        b'<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">'
        b'<rdf:Description rdf:about="" xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/"'
        b' photoshop:Credit="Studio"/></rdf:RDF>' + filler + b"</x:xmpmeta>"
    )
    buf = BytesIO()
    Image.new("RGB", (4, 4), (1, 2, 3)).save(buf, format="PNG")
    source = buf.getvalue()
    itxt = b"XML:com.adobe.xmp\x00\x00\x00\x00\x00" + packet
    chunk = (
        struct.pack(">I", len(itxt))
        + b"iTXt"
        + itxt
        + struct.pack(">I", zlib.crc32(b"iTXt" + itxt))
    )
    at = source.index(b"IEND") - 4
    stored = await _stored(admin_client, mem_storage, "x.png", source[:at] + chunk + source[at:])
    assert b"Studio" not in stored and b"xxxxxxxx" not in stored


@pytest.mark.asyncio
async def test_an_unsafe_url_in_the_xmp_is_dropped_and_the_rest_of_the_credit_kept(
    admin_client: httpx.AsyncClient, mem_storage: _MemStorage, tmp_path: Path
) -> None:
    packet = (
        b'<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">'
        b'<rdf:Description rdf:about="" xmlns:xmpRights="http://ns.adobe.com/xap/1.0/rights/"'
        b' xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/" photoshop:Credit="Studio"'
        b' xmpRights:WebStatement="javascript:alert(1)"/></rdf:RDF></x:xmpmeta>'
    )
    stored = await _stored(
        admin_client, mem_storage, "x.jpg", _with_xmp(_fixture("base.jpg"), packet)
    )
    assert b"javascript" not in stored
    assert b"Studio" in stored  # the attribute form of a simple property is read too


@pytest.mark.parametrize(
    ("name", "data"),
    [
        # A JFIF header and then nothing: no frame, no scan, no EOI.
        ("trunc.jpg", b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00"),
        # An IHDR chunk that runs off the end of the file.
        ("bad.png", b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR\x00\x00"),
        # A RIFF size that lies (zero), over a payload that is not VP8.
        ("bad.webp", b"RIFF\x00\x00\x00\x00WEBPVP8 fake-payload"),
        # A block introducer GIF does not have.
        ("bad.gif", b"GIF89a\x01\x00\x01\x00\x00\x00\x00\x99"),
    ],
)
@pytest.mark.asyncio
async def test_a_container_the_stripper_cannot_walk_is_refused_and_nothing_is_stored(
    admin_client: httpx.AsyncClient, mem_storage: _MemStorage, name: str, data: bytes
) -> None:
    resp = await _upload(admin_client, name, data)
    assert resp.status_code == 415, resp.text
    assert mem_storage.blobs == {}


# --- C3: every door that stores an original -----------------------------------------------------


@pytest.mark.asyncio
async def test_the_byte_restore_strips_too(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, mem_storage: _MemStorage
) -> None:
    import uuid

    mid = uuid.uuid4()
    db_session.add(
        Media(
            id=mid,
            filename="phone",
            content_type="image/jpeg",
            size_bytes=1,
            storage_key=f"media/phone-{mid}.jpg",
        )
    )
    await db_session.commit()
    resp = await admin_client.put(
        f"/api/media/{mid}/bytes",
        files={"file": ("phone.jpg", _fixture("phone.jpg"), "image/jpeg")},
    )
    assert resp.status_code == 200, resp.text
    (stored,) = mem_storage.blobs.values()
    _assert_no_leaks(stored)
    assert resp.json()["size_bytes"] == len(stored)


@pytest.fixture
def _fresh_storage() -> Iterator[None]:
    from core import storage as storage_module

    get_storage = storage_module.get_storage
    if hasattr(get_storage, "cache_clear"):
        get_storage.cache_clear()
    yield
    if hasattr(get_storage, "cache_clear"):
        get_storage.cache_clear()


@pytest.mark.asyncio
@pytest.mark.usefixtures("_fresh_storage")
async def test_the_seed_strips_too(db_session: AsyncSession, tmp_path: Path) -> None:
    seed_dir = tmp_path / "seed"
    seed_dir.mkdir()
    (seed_dir / "gallery_2_hermann.jpg").write_bytes(_fixture("phone.jpg"))
    media_root = tmp_path / "media"
    media_root.mkdir()
    settings: Settings = get_settings().model_copy(
        update={"SEED_MEDIA_DIR": str(seed_dir), "MEDIA_ROOT": str(media_root)}
    )

    await ensure_seed_media(db_session, settings)

    row = (
        await db_session.execute(select(Media).where(Media.filename == "gallery_2_hermann.jpg"))
    ).scalar_one()
    stored = (media_root / row.storage_key).read_bytes()
    _assert_no_leaks(stored)
    assert row.size_bytes == len(stored)

    # The seed's other door: a row whose bytes went missing is restored from the seed file.
    (media_root / row.storage_key).unlink()
    await ensure_seed_media(db_session, settings)
    _assert_no_leaks((media_root / row.storage_key).read_bytes())


# --- independent container readers (the tests do not trust the code under test) -----------------


def _png_chunks(data: bytes, kind: bytes) -> list[bytes]:
    out, i = [], 8
    while i < len(data):
        (length,) = struct.unpack(">I", data[i : i + 4])
        if data[i + 4 : i + 8] == kind:
            out.append(data[i + 8 : i + 8 + length])
        i += 12 + length
    return out


def _riff_chunks(data: bytes, kind: bytes) -> list[bytes]:
    out, i = [], 12
    while i + 8 <= len(data):
        (size,) = struct.unpack("<I", data[i + 4 : i + 8])
        if data[i : i + 4] == kind:
            out.append(data[i + 8 : i + 8 + size])
        i += 8 + size + (size & 1)
    return out
