"""Build the BACKLOG-0514 metadata fixtures (Jen). Run once; the outputs are committed.

    cd templates/backend && .venv/bin/python -m tests.fixtures.metadata.build

Needs exiftool on PATH: it writes the blocks a phone or an editor writes (IFD1, IPTC, XMP,
the Photoshop thumbnail), so the fixtures carry what the real tools write, not what our own
stripper expects to find. The bytes no tool writes on demand (MPF, a motion-photo trailer,
an unknown APPn, PNG tIME) are spliced in here by hand, each with its marker named.

Every fixture carries the house credit (skills/content/image-descriptions-and-credit.md) and
a marker of each kind Orly's field list drops, so one fixture per container proves both
halves: the allowlist survives, everything else goes.
"""

from __future__ import annotations

import shutil
import struct
import subprocess
import zlib
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageCms, PngImagePlugin

HERE = Path(__file__).resolve().parent

ARTIST = "Jessica Siemens"
COPYRIGHT = "© 2026 Jessica Siemens"
CREDIT = "Jessica Siemens Studio"
WEB_STATEMENT = "https://jessicasiemens.example/rights"
WORK_URL = "https://jessicasiemens.example"

#: The drop markers. A test greps the stripped bytes for each: none may survive.
LEAKS = (
    b"SCH-I535",  # IFD0 Model
    b"BODY123456",  # Exif BodySerialNumber
    b"LENS987",  # Exif LensSerialNumber
    b"VENDOR-SERIAL",  # MakerNote
    b"12 Elm St",  # COM / tEXt / GIF comment
    b"Toronto",  # IPTC City, XMP photoshop:City
    b"MOTIONPHOTO",  # bytes after EOI
    b"GAINMAP",  # APP2 MPF
    b"C2PA-JUMBF",  # APP11
    b"CreatorTool-Phone",  # XMP xmp:CreatorTool
)


def _pattern(size: tuple[int, int]) -> Image.Image:
    """A deterministic gradient, so a decoded-pixel comparison has something to compare."""
    w, h = size
    img = Image.new("RGB", size)
    img.putdata(
        [((x * 255) // w, (y * 255) // h, (x * y) % 256) for y in range(h) for x in range(w)]
    )
    return img


def _phone_exif() -> Image.Exif:
    ex = Image.Exif()
    ex[0x010F] = "samsung"  # Make
    ex[0x0110] = "SCH-I535"  # Model
    ex[0x0132] = "2026:01:02 03:04:05"  # ModifyDate
    sub = ex.get_ifd(0x8769)
    sub[0x9003] = "2026:01:02 03:04:05"  # DateTimeOriginal
    sub[0xA431] = "BODY123456"  # BodySerialNumber
    sub[0xA435] = "LENS987"  # LensSerialNumber
    sub[0x927C] = b"VENDOR-SERIAL-0001\x00"  # MakerNote
    gps = ex.get_ifd(0x8825)
    gps[0] = b"\x02\x02\x00\x00"
    gps[1] = "N"
    gps[2] = (43.0, 39.0, 12.5)
    gps[3] = "W"
    gps[4] = (79.0, 22.0, 48.0)
    return ex


def _exiftool(path: Path, *args: str) -> None:
    exe = shutil.which("exiftool")
    if exe is None:
        raise SystemExit("exiftool is not on PATH; it writes the fixtures' IPTC, XMP and IFD1")
    subprocess.run([exe, "-q", "-overwrite_original", *args, str(path)], check=True)


_CREDIT_ARGS = (
    f"-XMP-dc:Creator={ARTIST}",
    f"-XMP-dc:Rights={COPYRIGHT}",
    f"-XMP-photoshop:Credit={CREDIT}",
    "-XMP-xmpRights:Marked=True",
    f"-XMP-xmpRights:WebStatement={WEB_STATEMENT}",
    f"-XMP-iptcCore:CreatorWorkURL={WORK_URL}",
    "-XMP-exif:GPSLatitude=43.65",
    "-XMP-photoshop:City=Toronto",
    "-XMP-xmp:CreatorTool=CreatorTool-Phone",
    "-XMP-aux:SerialNumber=BODY123456",
)


_EXIF_CREDIT = (f"-EXIF:Artist={ARTIST}", f"-EXIF:Copyright={COPYRIGHT}")


def _segment(marker: int, payload: bytes) -> bytes:
    return bytes([0xFF, marker]) + struct.pack(">H", len(payload) + 2) + payload


def _first_dqt(data: bytes) -> int:
    """The primary image's first DQT, found by walking the segments: a plain search finds
    the one inside the IFD1 thumbnail first, and splicing there corrupts the APP1."""
    i = 2
    while data[i + 1] != 0xDB:
        i += 2 + struct.unpack(">H", data[i + 2 : i + 4])[0]
    return i


def build_jpeg() -> None:
    base = _pattern((64, 48))
    buf = BytesIO()
    base.save(buf, format="JPEG", quality=90)
    (HERE / "base.jpg").write_bytes(buf.getvalue())  # the scan the strip must keep, byte for byte

    icc = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    thumb = BytesIO()
    _pattern((16, 12)).save(thumb, format="JPEG", quality=50)
    (HERE / "_thumb.jpg").write_bytes(thumb.getvalue())

    phone = HERE / "phone.jpg"
    base.save(
        phone,
        format="JPEG",
        quality=90,
        exif=_phone_exif().tobytes(),
        icc_profile=icc,
        comment=b"shot at 12 Elm St",
    )
    _exiftool(
        phone,
        "-charset",
        "iptc=UTF8",
        "-IPTC:CodedCharacterSet=UTF8",
        f"-IPTC:By-line={ARTIST}",
        f"-IPTC:Credit={CREDIT}",
        f"-IPTC:CopyrightNotice={COPYRIGHT}",
        "-IPTC:City=Toronto",
        "-IPTC:Keywords=home",
        *_EXIF_CREDIT,
        *_CREDIT_ARGS,
        f"-ThumbnailImage<={HERE / '_thumb.jpg'}",
        f"-Photoshop:PhotoshopThumbnail<={HERE / '_thumb.jpg'}",
    )
    data = phone.read_bytes()
    # MPF and APP11 go just before the first DQT, where a phone's encoder puts them; the
    # motion-photo trailer goes after EOI, where Android and Pixel put the MP4.
    at = _first_dqt(data)
    mpf = _segment(0xE2, b"MPF\x00MM\x00\x2a\x00\x00\x00\x08\x00\x00\x00\x00\x00\x00GAINMAP")
    app11 = _segment(0xEB, b"JP\x00\x00C2PA-JUMBF")
    trailer = b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isomMOTIONPHOTO" + b"\x00" * 64
    phone.write_bytes(data[:at] + mpf + app11 + data[at:] + trailer)
    (HERE / "_thumb.jpg").unlink()


def build_rotated() -> None:
    """400x300 stored, Orientation 6: a browser draws it 300 wide, 400 tall. The top band is
    red in storage, so upright it is the RIGHT edge that is red."""
    img = Image.new("RGB", (400, 300), (20, 20, 200))
    img.paste((220, 20, 20), (0, 0, 400, 60))
    ex = Image.Exif()
    ex[0x0112] = 6
    img.save(HERE / "rotated.jpg", format="JPEG", quality=90, exif=ex.tobytes())


def _png_chunk(kind: bytes, payload: bytes) -> bytes:
    return (
        struct.pack(">I", len(payload))
        + kind
        + payload
        + struct.pack(">I", zlib.crc32(kind + payload))
    )


def build_png() -> None:
    info = PngImagePlugin.PngInfo()
    info.add_text("Comment", "shot at 12 Elm St")
    info.add_text("Location", "Toronto", zip=True)  # zTXt
    ex = Image.Exif()
    ex[0x0110] = "SCH-I535"
    ex[0x013B] = ARTIST
    path = HERE / "credit.png"
    _pattern((40, 30)).save(path, format="PNG", pnginfo=info, exif=ex.tobytes())
    _exiftool(path, *_CREDIT_ARGS)
    data = path.read_bytes()
    at = data.index(b"IEND") - 4
    t = _png_chunk(b"tIME", struct.pack(">HBBBBB", 2026, 1, 2, 3, 4, 5))
    path.write_bytes(data[:at] + t + data[at:])


def build_webp() -> None:
    ex = Image.Exif()
    ex[0x0110] = "SCH-I535"
    gps = ex.get_ifd(0x8825)
    gps[1] = "N"
    gps[2] = (43.0, 39.0, 12.5)
    path = HERE / "credit.webp"
    _pattern((40, 30)).save(path, format="WEBP", lossless=True, exif=ex.tobytes())
    _exiftool(path, *_EXIF_CREDIT, *_CREDIT_ARGS)


def build_gif() -> None:
    frames = [_pattern((20, 16)).convert("P"), _pattern((20, 16)).rotate(180).convert("P")]
    path = HERE / "comment.gif"
    frames[0].save(
        path,
        format="GIF",
        save_all=True,
        append_images=frames[1:],
        loop=0,
        comment=b"shot at 12 Elm St",
    )
    _exiftool(path, "-XMP-xmp:CreatorTool=CreatorTool-Phone")


if __name__ == "__main__":
    build_jpeg()
    build_rotated()
    build_png()
    build_webp()
    build_gif()
    for name in ("phone.jpg", "rotated.jpg", "credit.png", "credit.webp", "comment.gif"):
        print(name, (HERE / name).stat().st_size)
