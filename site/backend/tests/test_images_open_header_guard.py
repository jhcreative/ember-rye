"""The decode guard, after `_open_header` was factored out of `_open` (MEDIA-DIM, Orly).

`df04be78` MOVED a security guard. `_open` used to open the bytes, bound them by declared
pixel count, `load()` them, and only then check `img.format` against `ACCEPTED_FORMATS`;
that whole sequence now lives in `_open_header`, which `_open` and `probe_dimensions` both
call. Two callers, one definition — but before this file nothing asserted the FORMAT
allowlist at all (the only pre-existing coverage of the pair was the bomb bound in
`test_media_variant_hardening.py`, and that with a monkeypatched `MAX_DECODE_PIXELS`).
Dropping `ACCEPTED_FORMATS` entirely would have left the suite green.

So this is a REGRESSION file, not a feature file. It pins the rejection contract of the
extracted guard at its real production constants, on both callers:

  - the format allowlist — a TIFF/BMP/ICO/PPM decodes fine in Pillow and must still be
    refused; SVG is an executable document (ADR-0009) and must never reach the pipeline;
  - the decompression-bomb bound at the real `MAX_DECODE_PIXELS`, by DECLARED dimensions,
    before any pixel is allocated;
  - `_open` still calls `load()`, so a file with a good header and a corrupt payload is
    still refused (the check moving into the header function must not have made `_open`
    header-only);
  - `probe_dimensions` refuses everything `_open` refuses and RETURNS rather than raises —
    it runs over arbitrary stored bytes on every boot, inside an unguarded call in the
    startup lifespan.
"""

from __future__ import annotations

import struct
import zlib
from io import BytesIO

import pytest
from PIL import Image

from core.images import (
    ACCEPTED_FORMATS,
    MAX_DECODE_PIXELS,
    LogoError,
    _open,
    _open_header,
    probe_dimensions,
)


def _encoded(fmt: str, size: tuple[int, int] = (64, 64), mode: str = "RGB") -> bytes:
    buf = BytesIO()
    Image.new(mode, size).save(buf, format=fmt)
    return buf.getvalue()


def _png_declaring(width: int, height: int) -> bytes:
    """A 1x1 PNG whose IHDR LIES about its size — the classic decompression bomb shape:
    a tiny file that claims gigapixels. The CRC is recomputed so Pillow parses the header
    rather than rejecting the chunk."""
    data = bytearray(_encoded("PNG", (1, 1)))
    data[16:24] = struct.pack(">II", width, height)
    data[29:33] = struct.pack(">I", zlib.crc32(bytes(data[12:29])) & 0xFFFFFFFF)
    return bytes(data)


# --- the format allowlist ------------------------------------------------------------

# Every one of these DECODES in Pillow. That is the point: the allowlist, not the
# decoder's ability, is what decides. SVG additionally carries script (ADR-0009).
_REFUSED_FORMATS = [
    ("TIFF", _encoded("TIFF")),
    ("BMP", _encoded("BMP")),
    ("ICO", _encoded("ICO")),
    ("PPM", _encoded("PPM")),
]


@pytest.mark.parametrize("name,data", _REFUSED_FORMATS, ids=[n for n, _ in _REFUSED_FORMATS])
def test_open_refuses_a_decodable_but_unlisted_format(name: str, data: bytes) -> None:
    assert name not in ACCEPTED_FORMATS
    assert Image.open(BytesIO(data)).format == name  # Pillow is willing; we are not
    with pytest.raises(LogoError) as exc:
        _open(data)
    assert exc.value.code == "LOGO_UNREADABLE"


@pytest.mark.parametrize("name,data", _REFUSED_FORMATS, ids=[n for n, _ in _REFUSED_FORMATS])
def test_probe_refuses_the_same_unlisted_formats(name: str, data: bytes) -> None:
    assert probe_dimensions(data) is None


@pytest.mark.parametrize("fmt", sorted(ACCEPTED_FORMATS))
def test_open_and_probe_agree_on_every_allowlisted_format(fmt: str) -> None:
    data = _encoded(fmt, (33, 17), mode="P" if fmt == "GIF" else "RGB")
    assert _open(data).format == fmt
    assert probe_dimensions(data) == (33, 17)


def test_svg_is_refused_by_both_callers() -> None:
    svg = (
        b'<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10">'
        b"<script>alert(1)</script></svg>"
    )
    with pytest.raises(LogoError):
        _open(svg)
    assert probe_dimensions(svg) is None


# --- the decompression-bomb bound ----------------------------------------------------


def test_open_refuses_a_bomb_at_the_real_decode_ceiling() -> None:
    """Not monkeypatched: the bound that ships. 8000x8000 = 64 Mpx is over
    MAX_DECODE_PIXELS but UNDER Pillow's own guard (which fires at 2x), so this asserts
    OUR explicit check rather than Pillow's."""
    side = 8_000
    assert MAX_DECODE_PIXELS < side * side < 2 * MAX_DECODE_PIXELS
    with pytest.raises(LogoError):
        _open(_png_declaring(side, side))
    assert probe_dimensions(_png_declaring(side, side)) is None


def test_open_refuses_a_bomb_past_pillows_own_guard() -> None:
    with pytest.raises(LogoError):
        _open(_png_declaring(65_535, 65_535))
    assert probe_dimensions(_png_declaring(65_535, 65_535)) is None


def test_bomb_is_refused_from_the_header_alone() -> None:
    """`_open_header` must decide this without `load()` — that is the whole reason the
    bound is expressed in DECLARED dimensions."""
    with pytest.raises(LogoError):
        _open_header(_png_declaring(8_000, 8_000))


# --- `_open` still decodes -----------------------------------------------------------


def _png_with_corrupt_pixels() -> bytes:
    """A PNG with a valid IHDR and a wrecked zlib stream: the header parses, the pixels
    do not. The only input that distinguishes `_open_header` from `_open`."""
    data = _encoded("PNG", (200, 200))
    idat = data.find(b"IDAT")
    wrecked = bytes(b ^ 0xFF for b in data[idat + 8 : idat + 16])
    return data[: idat + 8] + wrecked + data[idat + 16 :]


def test_open_still_loads_pixels_so_a_corrupt_payload_is_refused() -> None:
    """The guard moving into a header-only function must not have made `_open`
    header-only. This file's IHDR is perfect — `_open_header` accepts it, and ONLY the
    `load()` that `_open` still calls catches the wrecked pixel data. If `_open` ever
    became `return _open_header(data)`, this is the test that fails."""
    corrupt = _png_with_corrupt_pixels()
    assert _open_header(corrupt).size == (200, 200)  # header is fine
    with pytest.raises(LogoError) as exc:
        _open(corrupt)
    assert exc.value.code == "LOGO_UNREADABLE"
    # And the probe reports the header's honest answer: it never claimed to decode, and
    # a row whose bytes are corrupt still gets a truthful intrinsic ratio for its box.
    assert probe_dimensions(corrupt) == (200, 200)


# --- probe_dimensions returns, never raises ------------------------------------------

_HOSTILE = [
    b"",
    b"\x00\xff" * 512,
    b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n",
    b"<html><body>hi</body></html>",
    _encoded("GIF", mode="P")[:20],
    _encoded("JPEG", (200, 200))[:100],
    _encoded("WEBP")[:24],
    _png_declaring(0, 0),
    _png_declaring(1, 0),
]


@pytest.mark.parametrize("data", _HOSTILE, ids=range(len(_HOSTILE)))
def test_probe_returns_none_and_never_raises_on_hostile_bytes(data: bytes) -> None:
    """`probe_dimensions` is called UNGUARDED inside `backfill_media_dimensions`, which
    runs in the startup lifespan over whatever bytes storage happens to hold. Anything it
    raises stops the instance from starting."""
    assert probe_dimensions(data) is None


def test_probe_refuses_a_zero_axis_rather_than_storing_it() -> None:
    """A stored `width=0` becomes `width="0"` in real public markup."""
    assert probe_dimensions(_png_declaring(0, 0)) is None
    assert probe_dimensions(_png_declaring(1, 0)) is None
